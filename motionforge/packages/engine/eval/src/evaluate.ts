import { placeDepthLayers } from './depth-placement.js';
/**
 * Stage 4 evaluation: hierarchy, shapes, masks, effects, nesting, colour.
 *
 * `evaluateFrame` remains the only entry point and the only thing that knows how
 * a document becomes an IR. Stage 4 added capability, not a second pathway: the
 * solids-only path it had in Stage 3 is the `kind === 'solid'` branch of the same
 * traversal, unchanged in output.
 *
 * ## Determinism
 *
 * No clock, no randomness, no iteration over a `Map` where order could depend on
 * insertion history that itself depends on edit order in a way the document does
 * not record. Layers are walked in array order; parents are looked up in an index
 * built from that same array. Two evaluations of one frame are byte-identical,
 * and `evaluateFrame` is callable in any order without changing any result.
 */
import { isLayerActiveAt, type ColorSpaceName, type Composition, type DocumentTypedTrack, type EmitterSettings, type Layer, type ProjectDocument, type SimulationSettings } from '@mf/doc';
import { buildSnapshot, simulateParticles } from '@mf/sim';
import { animateCluster } from './kinetic.js';
import { cachedGlyphOutline, defaultFontId, fontDescriptor, layoutText, loadedFont } from '@mf/text';
import { animateLayer, sampleTypedKeys, typedTrackKey, effectTrackKey, indexTracks, narrowDocumentTracks, resolveTransform, sampleTrack, type Track } from '@mf/anim';
import {
  COMPOSITION_LIMITS,
  IR_LIMITS,
  RENDER_IR_VERSION,
  composeTransforms,
  frameSignature,
  linearFromSrgb,
  mat3FromTRS,
  multiplyMat3,
  srgbToLinear,
  type BlendMode,
  type EvaluatedFrame,
  type GroupNode,
  type ImageNode,
  type IrEffect,
  type IrMask,
  type IrShapeGeometry,
  type Mat3,
  type SceneNode,
  type ShapeNode,
  type SolidNode,
  type TextCluster,
  type TextNode,
  type ParticleNode,
  type ParticleTrail,
  type EvaluationMode,
  type Scene3DRender,
  type Scene3DModelIr,
  type Scene3DEnvironmentIr,
  particleBudget,
} from '@mf/ir';
import { buildScene3DNode } from './scene3d.js';

const DEG_TO_RAD = Math.PI / 180;

/**
 * Decoded pixels for one asset, keyed by asset id.
 *
 * ## Why the evaluator takes pixels rather than fetching them
 *
 * `evaluateFrame` must stay synchronous and pure: it is called from the preview
 * loop, from tests, and from the reference renderer's fixtures, and a fetch inside
 * it would make the same frame evaluate differently depending on what had finished
 * loading. So the caller decodes once, off the hot path, and passes a map.
 *
 * When a pixel source is supplied but an asset is missing from it, the layer is
 * **reported as skipped** with the asset named — never silently dropped and never
 * drawn as a solid, which would be a plausible-looking lie about the project's
 * contents. When no pixel source is supplied at all, image layers are skipped with
 * a reason that says so; that is the headless/test case, and it is distinct from
 * "the file is gone".
 */
export interface ImagePixel {
  readonly width: number;
  readonly height: number;
  /** Straight-alpha, sRGB-encoded RGBA8, row-major. Immutable once published (R2.4). */
  readonly data: Uint8ClampedArray;
  /**
   * Producer-issued identity of `data` — e.g. `graph:<id>@<plan signature>`. Optional: without it
   * the bytes are hashed once per buffer. Carried onto the image node as `revision`.
   */
  readonly revision?: string;
}

export type ImagePixelSource = ReadonlyMap<string, ImagePixel>;

/**
 * Parsed 3D models by asset id (R6.5), for model objects in 3D layers. Supplied by the caller for
 * the reason `imagePixels` is: parsing a glTF file is asynchronous and needs a browser, and the
 * evaluator must stay a pure function of its inputs.
 */
export type Scene3DModelSource = ReadonlyMap<string, Scene3DModelIr>;

/** Decoded HDR environment maps by asset id (R6.7), supplied by the caller for the same reason. */
export type Scene3DEnvironmentSource = ReadonlyMap<string, Scene3DEnvironmentIr>;

/**
 * What the evaluator asks for when it reaches a graph layer (R5.1).
 *
 * A graph is shared across layers and its output depends on time and on the host layer's animated
 * parameters, so one picture per graph id cannot be right. The evaluator therefore asks per layer,
 * at the layer's own time — which only it knows once nesting and start offsets are applied.
 */
export interface GraphFrameRequest {
  readonly graphId: string;
  readonly layerId: string;
  /** The layer's local frame: its composition's frame minus the layer's start offset. */
  readonly frame: number;
  /** The same instant in seconds, at the layer's composition's frame rate. */
  readonly seconds: number;
  /**
   * Animated graph parameters at this frame, keyed `<nodeId>.<param>`: a number for a scalar track,
   * four linear channels for a typed colour track. Only parameters with a track appear.
   */
  readonly params: ReadonlyMap<string, number | readonly number[]>;
}

export type GraphFrameResult = { readonly ok: true; readonly pixels: ImagePixel } | { readonly ok: false; readonly reason: string };

/** Runs a graph for one layer at one frame. Must be a pure function of its request and the document. */
export type GraphFrameRenderer = (request: GraphFrameRequest) => GraphFrameResult;

export interface EvaluateOptions {
  readonly compositionId?: string;
  readonly imagePixels?: ImagePixelSource;
  /** Parsed models for 3D model objects (R6.5). Absent: every model object draws nothing, reported. */
  readonly models?: Scene3DModelSource;
  /** Decoded environment maps for 3D scenes (R6.7). Absent: a scene with an environment is lit without it, reported. */
  readonly environments?: Scene3DEnvironmentSource;
  /**
   * 3D layer id → its rendered pixels for this frame.
   *
   * Supplied by the caller for the same reason `imagePixels` is: rendering a 3D scene needs a
   * device, and a device inside the evaluator would make a frame's output depend on whether a
   * GPU was available and on what the previous frame left in a cache. Evaluation stays a pure
   * function of `(document, frame)`; whoever holds the device renders first and passes the
   * result in.
   *
   * Absent means "3D layers cannot be rendered here" — the headless and CPU-reference case —
   * and the layer is reported through `skipped`, never drawn as a black rectangle.
   */
  readonly scene3dRenders?: ReadonlyMap<string, Scene3DRender>;
  /**
   * Graph id → the sentence explaining why that graph produced no image.
   *
   * Supplied by whoever ran the graph, because only they know whether it failed to
   * compile, had no output chosen, or simply rendered nothing.
   */
  readonly graphReasons?: ReadonlyMap<string, string>;
  /**
   * Per-layer, per-frame graph rendering (R5.1). When present it is the only source of graph
   * pixels and `imagePixels`' `graph:<id>` entries are not consulted; absent, the evaluator falls
   * back to those entries (one picture per graph, the pre-R5 contract that tests still use).
   */
  readonly graphFrame?: GraphFrameRenderer;
  /**
   * Font id → why it is unavailable.
   *
   * The caller loads fonts (an async operation) and passes the failures in, so the
   * evaluator itself stays synchronous and deterministic — the property every test in
   * this layer relies on.
   */
  readonly textUnavailable?: ReadonlyMap<string, string>;
  /**
   * How much of each particle batch to draw (Stage 8).
   *
   * A **render-time** input, defaulted to `preview`. It never changes what the simulation
   * computes — only the `budget` on the emitted `ParticleNode` — so a frame evaluated in
   * `draft` and the same frame evaluated in `final` describe identical particle positions.
   * See `@mf/ir`'s `evaluation-mode.ts` for why this is not a document field.
   */
  readonly evaluationMode?: EvaluationMode;
  /**
   * Audio-driven property values for this frame (Stage 9), keyed `layerId::property`.
   *
   * ## Why this arrives as numbers rather than as bindings
   *
   * The evaluator must never depend on an `AudioContext`, an analysis, or a decoded buffer — it
   * is synchronous and pure, and that is what makes every frame reproducible. So the caller
   * resolves bindings to numbers *before* evaluation, and hands them in exactly as it hands in
   * `imagePixels` and `textUnavailable`.
   *
   * ## Why the shape is this shape
   *
   * The keys are precisely the keys `@mf/anim`'s `indexTracks` produces, and the values are in
   * the property's own units. They are merged into the **same track map** the resolver already
   * reads, which is the whole of the "no second animation mechanism" requirement: there is one
   * resolution order, one sampler, and one place a property's value comes from. A binding is an
   * animated source, full stop.
   */
  readonly bindingValues?: ReadonlyMap<string, number>;
}

/** One entry of `EvaluateOk.skipped`. */
export interface SkippedLayer {
  readonly layerId: string;
  readonly reason: string;
  /** The layer is drawn; the reason is a note about how (BUG-58). Absent: the layer drew nothing. */
  readonly drawn?: true;
}

export interface EvaluateOk {
  readonly ok: true;
  readonly frame: EvaluatedFrame;
  readonly signature: string;
  /**
   * Layers that were deliberately not rendered, with a reason.
   *
   * Part of the success value rather than a failure: a project containing one
   * unsupported layer still evaluates, and the caller can show "this layer renders
   * nothing because …". Silently dropping it would be the dishonesty the brief
   * forbids; failing the whole frame would be worse for the author.
   *
   * `drawn: true` marks a **note** about a layer that is drawn — an environment map not loaded
   * yet, a model's missing clip, a missing font drawn in Noto Sans — so no surface calls it an
   * omission (BUG-58: the viewport caption said "1 layer is not drawn" for all of these).
   */
  readonly skipped: readonly SkippedLayer[];
}

export interface EvaluateFailure {
  readonly ok: false;
  readonly reason:
    | 'no-composition'
    | 'not-finite'
    | 'too-many-nodes'
    | 'oversize'
    | 'unsupported-layer'
    | 'missing-composition'
    | 'composition-cycle'
    | 'nesting-too-deep'
    | 'invalid-colour-config';
  readonly detail: string;
}

export type EvaluateOutcome = EvaluateOk | EvaluateFailure;

/** A layer resolved into composition space, ready to become a scene node. */
interface Resolved {
  readonly layer: Layer;
  /** Own transform composed with every ancestor group transform. */
  readonly transform: ReturnType<typeof mat3FromTRS>;
  /**
   * The opacity this node is drawn at **inside its container**: its own opacity.
   *
   * BUG-21 (fixed in R3.4): this used to be the product of the layer's and every ancestor group's
   * opacity, while each group container also applied its own opacity to its composited children —
   * so a group at 50% drew its contents at 25%. Every group is emitted as a container that both
   * renderers composite once at the group's own opacity (that is what makes overlapping children
   * blend as one picture), so a child must carry only its own; the inheritance happens by nesting.
   */
  readonly opacity: number;
  /** This layer's own opacity, which containers apply to their composited result. */
  readonly ownOpacity: number;
  readonly hidden: boolean;
}

/**
 * Build the parent → children index for one composition.
 *
 * Flat storage with `parentId` links means children must be gathered before they
 * can be walked. Insertion order is the document order of `composition.layers`,
 * which is what makes sibling paint order stable across edits and reloads.
 */
function indexHierarchy(composition: Composition): {
  readonly roots: readonly Layer[];
  readonly childrenOf: ReadonlyMap<string, readonly Layer[]>;
} {
  const childrenOf = new Map<string, Layer[]>();
  const roots: Layer[] = [];
  const groupIds = new Set(composition.layers.filter((l) => l.kind === 'group').map((l) => l.id as string));

  for (const layer of composition.layers) {
    const parent = layer.parentId;
    // A parentId pointing at a non-group or a missing layer would be a validation
    // error; treating it as a root here keeps evaluation total even for a document
    // that bypassed validation, and the result is visibly wrong rather than
    // infinite.
    if (parent && groupIds.has(parent as string)) {
      const list = childrenOf.get(parent as string);
      if (list) list.push(layer);
      else childrenOf.set(parent as string, [layer]);
    } else {
      roots.push(layer);
    }
  }
  return { roots, childrenOf };
}

/** Resolve a layer's inherited transform and opacity by walking up to the root. */
function resolveLayer(
  layer: Layer,
  byId: ReadonlyMap<string, Layer>,
  frame: number,
  tracks: ReadonlyMap<string, Track>,
): Resolved {
  const chain: Layer[] = [layer];
  let cursor: Layer | undefined = layer;
  const guard = new Set<string>([layer.id as string]);
  while (cursor?.parentId) {
    const parent = byId.get(cursor.parentId as string);
    if (!parent || guard.has(parent.id as string)) break; // cycle: validation's job, bounded here
    guard.add(parent.id as string);
    chain.unshift(parent);
    cursor = parent;
  }

  let transform = mat3FromTRS(0, 0, 1, 1, 0);
  let opacity = 1;
  let ownOpacity = 1;
  let hidden = false;
  for (let i = 0; i < chain.length; i += 1) {
    const node = chain[i]!;
    const t = resolveTransform(node.id as string, node.transform, tracks, frame);
    transform = multiplyMat3(transform, mat3FromTRS(t.x, t.y, t.scaleX, t.scaleY, t.rotationDeg * DEG_TO_RAD));
    /**
     * The anchor (v5): the position places the anchor, and scale and rotation pivot about it, so
     * the layer's own content is shifted by −anchor *inside* the TRS. Applied for every link in the
     * chain, because a child lives in its parent's layer space, which the parent's anchor shifts.
     * Absent means (0, 0) and multiplies by nothing, keeping every v4 layer bit-identical.
     */
    if (node.anchor && (node.anchor.x !== 0 || node.anchor.y !== 0)) {
      transform = multiplyMat3(transform, mat3FromTRS(-node.anchor.x, -node.anchor.y, 1, 1, 0));
    }
    if (i === chain.length - 1) { ownOpacity = t.opacity; opacity = t.opacity; }
    if (!node.visible) hidden = true;
  }
  return { layer, transform, opacity, ownOpacity, hidden };
}

/** Convert document geometry to IR geometry. Structural copy, no reinterpretation. */
const toIrGeometry = (g: Layer['shape']): IrShapeGeometry => g as IrShapeGeometry;

/**
 * Resolve a layer's masks.
 *
 * Returns an empty array for no masks, which the renderer treats as "fully
 * visible" — the identity that keeps an unmasked layer byte-identical to its
 * Stage 3 rendering.
 */
function resolveMasks(layer: Layer): readonly IrMask[] {
  if (!layer.masks || layer.masks.length === 0) return [];
  return layer.masks.map((m) => ({
    id: m.id,
    mode: m.mode,
    inverted: m.inverted,
    feather: m.feather,
    geometry: toIrGeometry(m.geometry),
  }));
}

/**
 * Resolve a layer's effect stack, with animated parameters applied.
 *
 * Effect parameters are keyed as `effect.<effectId>.<param>` in the same track
 * list as transforms. They are resolved here rather than in the renderer so an
 * animated effect is indistinguishable from a static one downstream, and so the
 * renderer never needs an animation dependency.
 */
/**
 * Build the IR node for a text layer.
 *
 * ## The expensive part is shaping; nothing else is
 *
 * Layout is recomputed from the document every frame rather than cached. That sounds
 * wasteful and is not: shaping a headline is tens of microseconds, and the glyph
 * **outlines** — the actual cost — are cached inside `@mf/text` by (font, glyph), so the
 * second frame onwards only re-walks contours that already exist. Caching the layout as
 * well would need an invalidation key covering the text, font, size, spacing, width and
 * fallbacks; getting that wrong produces text that is one keystroke stale, which is a far
 * worse failure than re-running a fast pure function.
 *
 * ## Failure is reported, never silent
 *
 * Every early return carries a reason string that reaches the UI. A text layer that
 * renders nothing is the single most confusing state an authoring tool can have —
 * "where did my title go?" — so there is no path here that returns `null` without a
 * sentence explaining it.
 */
/** Trail sample count and spacing. Fixed, because a trail's density is part of its look. */
const TRAIL_SAMPLES = 8;

/**
 * Build a particle node for one layer at one frame.
 *
 * ## Where the simulation is run
 *
 * Here — inside evaluation — because that is the only place that knows the frame. The result
 * is a **snapshot**: finished positions and appearances. Nothing downstream learns that a
 * simulation happened, which is what lets the GPU path replace the CPU one without the
 * renderer noticing.
 *
 * ## Trails without a second simulation
 *
 * A trail is the particle's history. Re-running the simulation for each of eight trailing
 * times would multiply the cost by eight, and storing history across frames would make the
 * result depend on which frames were asked for — the one thing this architecture forbids. So
 * the trail is reconstructed by evaluating the *same* frames the emitter passed through
 * (`frame - k·spacing`), from the same seed, using the same pure path. It costs eight times
 * one evaluation, is exactly reproducible, and asks for nothing out of order that the
 * simulator cannot answer.
 */
function buildParticleNode(
  layer: Layer,
  resolved: { readonly transform: Mat3; readonly opacity: number },
  context: ParticleBuildContext,
): { readonly node: ParticleNode | null; readonly reason: string } {
  const content = layer.particle;
  if (!content) return { node: null, reason: 'This particle layer has no emitter, so it cannot simulate anything.' };

  const { emitter, simulation } = content;
  if (emitter.capacity <= 0) {
    return { node: null, reason: 'The emitter capacity is zero, so it will never produce a particle.' };
  }

  const budget = particleBudget(context.mode, emitter.capacity);
  const result = simulateParticles({
    emitter,
    simulation,
    frame: context.frame - (context.simulationStart ?? 0),
    fpsNumerator: context.fpsNumerator,
    fpsDenominator: context.fpsDenominator,
  });
  const snapshot = buildSnapshot(result.state, emitter, 0, { maxInstances: emitter.capacity });
  if (snapshot.count === 0) {
    /**
     * An emitter before its first particle is **not** an error — it is a layer that has not
     * started yet. Reporting it as skipped would put a warning in the inspector for the first
     * frame of every burst emitter in the project, which trains the author to ignore warnings.
     */
    return { node: null, reason: '' };
  }

  const trails = emitter.trails ? buildTrails(emitter, simulation, snapshot, context) : null;

  const node: ParticleNode = {
    kind: 'particle',
    id: layer.id as string,
    transform: resolved.transform,
    opacity: resolved.opacity,
    masks: resolveMasks(layer),
    effects: resolveEffects(layer, context.frame, context.tracks),
    blend: BLEND_OF(layer),
    count: snapshot.count,
    x: snapshot.x,
    y: snapshot.y,
    size: snapshot.size,
    rotation: snapshot.rotation,
    opacityPerInstance: snapshot.opacity,
    r: snapshot.r,
    g: snapshot.g,
    b: snapshot.b,
    instanceIds: snapshot.ids,
    budget,
    trails,
    bounds: snapshotBounds(snapshot),
  };
  return { node, reason: '' };
}

export interface ParticleBuildContext {
  readonly frame: number;
  /**
   * The composition frame the simulation starts at: the layer's in point (v5), else 0. A layer
   * is not simulated before it exists, so its first visible frame shows what an emitter that
   * started then would show — the same picture as the layer had at frame 0 before it was trimmed.
   * Effects and other keyframed values still read `frame`, which is composition time.
   */
  readonly simulationStart?: number;
  readonly fpsNumerator: number;
  readonly fpsDenominator: number;
  readonly mode: EvaluationMode;
  readonly tracks: ReadonlyMap<string, Track>;
}

/** Tight box around the live particles, for hit-testing and diagnostics. */
function snapshotBounds(snapshot: {
  readonly count: number;
  readonly x: Float32Array;
  readonly y: Float32Array;
  readonly size: Float32Array;
}): { x: number; y: number; width: number; height: number } {
  if (snapshot.count === 0) return { x: 0, y: 0, width: 0, height: 0 };
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < snapshot.count; i += 1) {
    const half = (snapshot.size[i] ?? 0) / 2;
    const x = snapshot.x[i] ?? 0;
    const y = snapshot.y[i] ?? 0;
    minX = Math.min(minX, x - half);
    minY = Math.min(minY, y - half);
    maxX = Math.max(maxX, x + half);
    maxY = Math.max(maxY, y + half);
  }
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

/**
 * A particle's trail, reconstructed from earlier evaluations of the same pure simulation.
 *
 * Deliberately **not** a history buffer: a buffer would need cross-frame state, which makes a
 * frame's result depend on the frames asked for before it. Evaluating `frame − k·spacing`
 * costs more and is answerable in any order.
 */
function buildTrails(
  emitter: EmitterSettings,
  simulation: SimulationSettings,
  heads: { readonly count: number; readonly ids: Int32Array; readonly x: Float32Array; readonly y: Float32Array },
  context: ParticleBuildContext,
): ParticleTrail | null {
  const count = heads.count;
  const frame = context.frame - (context.simulationStart ?? 0);
  const { fpsNumerator, fpsDenominator } = context;
  const length = Math.max(2, Math.min(TRAIL_SAMPLES, Math.floor(emitter.trails?.length ?? TRAIL_SAMPLES)));
  const spacing = Math.max(1, Math.floor(emitter.trails?.spacingFrames ?? 2));

  const xs = new Float32Array(length * count);
  const ys = new Float32Array(length * count);
  const fade = new Float32Array(length);

  // Newest sample last, so `fade` rises toward the head and the renderer can draw oldest-first.
  for (let sample = 0; sample < length; sample += 1) {
    const ageBack = length - 1 - sample;
    const at = Math.max(0, frame - ageBack * spacing);
    const past = simulateParticles({
      emitter,
      simulation,
      frame: at,
      fpsNumerator,
      fpsDenominator,
    });
    const snap = buildSnapshot(past.state, emitter, 0, { maxInstances: emitter.capacity });
    /**
     * Pair by **identity**, not by index.
     *
     * A particle that died between samples shifts every later particle's index in the dense
     * snapshot. Copying index-for-index would draw every trail through its neighbour's
     * positions — a smear across the emitter rather than a tail behind each particle.
     */
    const indexById = new Map<number, number>();
    for (let i = 0; i < snap.count; i += 1) indexById.set(snap.ids[i]!, i);
    for (let i = 0; i < count; i += 1) {
      const id = heads.ids[i]!;
      const idx = indexById.get(id);
      if (idx === undefined) {
        // The particle did not exist yet at this sample: hold its head position so the trail
        // starts at the particle rather than at the origin.
        xs[i * length + sample] = heads.x[i]!;
        ys[i * length + sample] = heads.y[i]!;
      } else {
        xs[i * length + sample] = snap.x[idx]!;
        ys[i * length + sample] = snap.y[idx]!;
      }
    }
    fade[sample] = (sample + 1) / length;
  }

  return { length, x: xs, y: ys, fade };
}

function buildTextNode(
  layer: Layer,
  resolved: { transform: Mat3; opacity: number },
  ctx: {
    readonly frame: number;
    readonly tracks: ReadonlyMap<string, Track>;
    /** Font id → why it is not available, so a missing font is named rather than blank. */
    readonly textUnavailable?: ReadonlyMap<string, string>;
  },
): { node: TextNode | null; reason: string; note?: string } {
  const stored = layer.text;
  if (!stored) return { node: null, reason: 'This text layer has no content.' };
  if (stored.text.trim().length === 0) return { node: null, reason: 'This text layer is empty; type something to see it.' };

  /**
   * A missing font (R8.3, S-4/M-8) is drawn in the bundled Noto Sans rather than left blank, and
   * the note still names it and says why. Missing means: the app reported it unavailable, or
   * nothing knows the id at all (a project from a machine with other fonts). A face that is
   * registered but still loading is not missing. The substitute is deterministic — always the
   * same bundled face — so the preview and every export draw the same glyphs. When the fallback
   * itself is not loaded either, the layer is omitted with the reason, as before.
   */
  const fontProblem = ctx.textUnavailable?.get(stored.fontId)
    ?? (fontDescriptor(stored.fontId) === undefined && loadedFont(stored.fontId) === undefined ? `The font “${stored.fontId}” is not available.` : undefined);
  if (fontProblem !== undefined && (stored.fontId === defaultFontId || loadedFont(defaultFontId) === undefined)) return { node: null, reason: fontProblem };
  const note = fontProblem === undefined ? undefined : `${fontProblem} It is drawn in Noto Sans until the font is available.`;
  const content = note === undefined ? stored : { ...stored, fontId: defaultFontId };

  /**
   * Layout in **pixels**, not ems.
   *
   * `fontSize` is the em size, so multiplying the layout's em coordinates by it puts
   * clusters in composition pixels directly. Doing the multiplication once here means the
   * IR never carries an em anywhere, and a renderer cannot forget the conversion.
   */
  const layout = layoutText(content.text, {
    fontSize: content.fontSize,
    /**
     * `null` wraps only at explicit newlines. A text layer has no box yet, so inventing a
     * wrap width would silently break lines the author wrote as one.
     */
    maxWidth: null,
    lineHeight: content.lineHeight,
    align: content.align,
    fontId: content.fontId,
    fallbackFontIds: content.fallbackFontIds ?? [],
    letterSpacing: (content.letterSpacing ?? 0) * content.fontSize,
    wordSpacing: (content.wordSpacing ?? 0) * content.fontSize,
  });

  if (layout.clusters.length === 0) {
    return { node: null, reason: 'The text shaped to no glyphs; check the font covers these characters.' };
  }
  const noted = note === undefined ? {} : { note };

  const color = decodeColor(content.color, 'srgb-linear');
  const kinetic = content.kinetic;
  const count = layout.clusters.length;
  const clusters: TextCluster[] = [];
  /** Clusters skipped because the kinetic animation hides them now — as opposed to having no outline. */
  let hiddenByKinetic = 0;

  for (let i = 0; i < count; i += 1) {
    const cluster = layout.clusters[i]!;
    const anim = animateCluster(kinetic, i, count, ctx.frame, content.fontSize);
    if (anim.opacity <= 0) {
      hiddenByKinetic += 1;
      continue;
    }
    const font = loadedFont(cluster.fontId);
    if (!font) continue;

    /**
     * Cluster origin in pixels, with the kinetic offset applied in ems — so a "rise"
     * moves a cluster the same visual distance whether the type is 20 px or 200 px.
     */
    const originX = (cluster.x + anim.offsetX) * content.fontSize;
    const originY = (cluster.y + anim.offsetY) * content.fontSize;

    const contours: { x: number; y: number }[][] = [];
    for (const glyph of cluster.glyphs) {
      const outline = cachedGlyphOutline(font, glyph.glyphId);
      for (const contour of outline.contours) {
        contours.push(
          contour.points.map((point) => ({
            /**
             * Scale about the cluster's own origin, not the block's: scaling around the
             * block would slide a cluster sideways as it grows, which reads as a
             * different effect ("zoom") than the one requested ("pop in place").
             */
            x: originX + (glyph.offsetX + point.x * anim.scale) * content.fontSize,
            /**
             * **Plus** `point.y`, not minus.
             *
             * `@mf/text` emits outlines in a y-**down** space: a capital T has its baseline
             * at `y = 0` and its cap height at `y = −0.71`, and cluster origins arrive with
             * positive `y` going down the page — the same convention the rest of the IR
             * uses. Negating the point here flipped every glyph upside down while leaving
             * the layout in place, so text as familiar as "HarfBuzz" rendered as mirrored
             * nonsense at exactly the right position: a bug that reads like a font problem
             * and is one sign. Caught by looking at an evidence screenshot.
             */
            y: originY + (glyph.offsetY + point.y * anim.scale) * content.fontSize,
          })),
        );
      }
    }
    if (contours.length === 0) continue;
    clusters.push({ index: cluster.index, text: cluster.text, contours, color, opacity: anim.opacity });
  }

  if (clusters.length === 0) {
    // Only blame the animation when it actually hid something. Text made only of characters with
    // no outline (zero-width spaces, joiners) used to be reported as "hidden by the kinetic
    // animation" even on a layer with no animation at all (found in R2.5).
    return hiddenByKinetic > 0
      ? { node: null, reason: 'Every character is hidden at this frame by the kinetic animation.' }
      : { node: null, reason: 'The text has no visible glyphs — its characters have no outlines in this font.' };
  }

  return {
    node: {
      kind: 'text',
      id: layer.id as string,
      clusters,
      transform: resolved.transform,
      opacity: resolved.opacity,
      masks: resolveMasks(layer),
      effects: resolveEffects(layer, ctx.frame, ctx.tracks),
      blend: BLEND_OF(layer),
      bounds: textBounds(clusters),
    },
    reason: '',
    ...noted,
  };
}

/** Bounding box of every cluster, in node-local pixels. */
const textBounds = (clusters: readonly TextCluster[]): { x: number; y: number; width: number; height: number } => {
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const cluster of clusters) {
    for (const contour of cluster.contours) {
      for (const point of contour) {
        if (point.x < minX) minX = point.x;
        if (point.y < minY) minY = point.y;
        if (point.x > maxX) maxX = point.x;
        if (point.y > maxY) maxY = point.y;
      }
    }
  }
  if (!Number.isFinite(minX)) return { x: 0, y: 0, width: 0, height: 0 };
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
};

function resolveEffects(layer: Layer, frame: number, tracks: ReadonlyMap<string, Track>): readonly IrEffect[] {
  if (!layer.effects || layer.effects.length === 0) return [];
  return layer.effects.map((effect) => {
    const params: Record<string, number> = {};
    for (const [key, value] of Object.entries(effect.params)) {
      // Every track in this build is numeric (the anim model has one keyframe
      // shape), so an effect-parameter track is resolved by the same sampler.
      const track = tracks.get(effectTrackKey(layer.id as string, effect.id, key));
      params[key] = track ? resolveNumberTrack(track, frame, value) : value;
    }
    return {
      id: effect.id,
      type: effect.type,
      enabled: effect.enabled,
      opacity: effect.opacity,
      params,
      ...(effect.color ? { color: linearFromSrgb(effect.color.r, effect.color.g, effect.color.b, effect.color.a) } : {}),
      ...(effect.secondaryColor
        ? { secondaryColor: linearFromSrgb(effect.secondaryColor.r, effect.secondaryColor.g, effect.secondaryColor.b, effect.secondaryColor.a) }
        : {}),
    };
  });
}

/**
 * Resolve one effect-parameter track at a frame.
 *
 * Uses `sampleTrack` — the same sampler `resolveTransform` uses — so an effect
 * parameter and a transform property interpolate by identical arithmetic. The
 * fallback is the authored static value, never 0: a frame with no key must not
 * silently zero a parameter the author set.
 */
function resolveNumberTrack(track: Track, frame: number, fallback: number): number {
  const v = sampleTrack(track, frame);
  return v !== null && Number.isFinite(v) ? v : fallback;
}

/**
 * Blend mode of a layer, defaulting to `normal`.
 *
 * The document's union and the IR's union are structurally identical, but they are
 * separate declarations on purpose (rendering must not depend on the document
 * package). This is the one place a value crosses between them, so it is a named
 * function rather than an inline cast repeated at five call sites.
 */
const BLEND_OF = (layer: Layer): BlendMode => layer.blend ?? 'normal';

/**
 * The Stage 3 per-index colour, now only the fallback for a solid without `solid` content (which
 * validation rejects from v5). The migration bakes the same value via `legacySolidColor`.
 */
function layerFallbackColor(index: number): ReturnType<typeof linearFromSrgb> {
  const hue = ((index * 47) % 360) / 360;
  const f = (n: number): number => {
    const k = (n + hue * 12) % 12;
    const a = 0.45 * Math.min(0.5, 0.5);
    return 0.5 - a * Math.max(-1, Math.min(k - 3, Math.min(9 - k, 1)));
  };
  return linearFromSrgb(f(0), f(8), f(4), 1);
}

/** Colour authored in the document's input space, decoded to linear. */
/** Ids of layers with at least one track on a non-transform property (see `animateLayer`). */
function contentAnimatedLayers(tracks: ReadonlyMap<string, Track>, typed: ReadonlyMap<string, DocumentTypedTrack>): ReadonlySet<string> {
  const out = new Set<string>();
  for (const t of tracks.values()) {
    if (!(t.property as string).startsWith('transform.')) out.add(t.layerId);
  }
  for (const t of typed.values()) out.add(t.layerId as string);
  return out;
}

function decodeColor(c: { r: number; g: number; b: number; a: number }, inputSpace: string): ReturnType<typeof linearFromSrgb> {
  // `linearFromSrgb` is the sRGB decode; other registered spaces decode through
  // the same registry the renderer uses, so there is one definition of each.
  if (inputSpace === 'srgb' || inputSpace === 'rec709') return linearFromSrgb(c.r, c.g, c.b, c.a);
  return { r: c.r, g: c.g, b: c.b, a: c.a };
}

interface EvalContext {
  readonly doc: ProjectDocument;
  readonly frame: number;
  readonly byComposition: ReadonlyMap<string, Composition>;
  readonly tracksByComposition: ReadonlyMap<string, ReadonlyMap<string, Track>>;
  readonly inputSpace: string;
  /** Composition ids currently being evaluated, outermost first. Cycle guard. */
  readonly stack: readonly string[];
  readonly skipped: { layerId: string; reason: string; drawn?: true }[];
  readonly nodeCount: { value: number };
  readonly imagePixels: ImagePixelSource | null;
  readonly scene3dRenders: ReadonlyMap<string, Scene3DRender> | null;
  readonly models: Scene3DModelSource | null;
  readonly environments: Scene3DEnvironmentSource | null;
  /** Layer id → why its graph produced nothing, so the skip reason can say so. */
  readonly graphReasons: ReadonlyMap<string, string>;
  readonly graphFrame: GraphFrameRenderer | null;
  /**
   * Font id → why it could not be loaded.
   *
   * A project can reference a font this build does not ship — that is a normal state, not
   * an error, and the layer must say so. Passing the reasons in keeps the evaluator
   * synchronous: fonts are resolved by the caller before evaluation, which is also what
   * makes a frame's result a pure function of its inputs.
   */
  readonly textUnavailable: ReadonlyMap<string, string> | undefined;
  /**
   * Draw budget tier (Stage 8). Threaded through evaluation rather than read from a store so
   * that a frame's result stays a pure function of its inputs — including how much of a
   * particle batch the caller wanted drawn.
   */
  readonly evaluationMode: EvaluationMode;
  /** Audio-driven values, merged into the track map before resolution. */
  readonly bindingValues: ReadonlyMap<string, number>;
  /**
   * Frame rate of the composition being evaluated.
   *
   * On the context rather than read from `composition.settings` at the call site because the
   * particle path needs it three levels down (integration, trails, snapshot bounds) and passing
   * the composition through all of them would widen every signature.
   */
  readonly fpsNumerator: number;
  readonly fpsDenominator: number;
  /** Frame dimensions, needed to place a full-frame graph output. */
  readonly width: number;
  readonly height: number;
}

/**
 * Evaluate one composition's layers into scene nodes.
 *
 * Returns `null` only for a hard failure that must abort the whole frame (a
 * missing composition, a cycle, depth overflow). Per-layer problems are recorded
 * in `skipped` and the frame still renders.
 */
type CompositionResult =
  | { readonly ok: true; readonly nodes: readonly SceneNode[] }
  | { readonly ok: false; readonly failure: EvaluateFailure };

function evaluateComposition(composition: Composition, ctx: EvalContext, depth: number): CompositionResult {
  if (depth > COMPOSITION_LIMITS.maxNestingDepth) {
    return {
      ok: false,
      failure: {
        ok: false,
        reason: 'nesting-too-deep',
        detail: `Nested compositions exceed the ${String(COMPOSITION_LIMITS.maxNestingDepth)}-level limit (${[...ctx.stack, composition.id as string].join(' → ')}).`,
      },
    };
  }

  const { roots, childrenOf } = indexHierarchy(composition);
  const tracks = ctx.tracksByComposition.get(composition.id as string) ?? new Map<string, Track>();
  /**
   * Animated content (R4.1): every non-transform property in the registry (colours, sizes, font
   * size, stroke width, mask geometry and feather, effect parameters) is sampled here and written
   * into a per-frame copy of the layer, so the code below reads one value per property whether it
   * is animated or not. Only layers with such a track are copied; the rest are used as they are.
   * Parents are looked up in the same map, so a parent's animated anchor places its children.
   */
  const typedTracks = new Map<string, DocumentTypedTrack>();
  for (const t of composition.typedTracks ?? []) typedTracks.set(typedTrackKey(t.layerId as string, t.property), t);
  const contentAnimated = contentAnimatedLayers(tracks, typedTracks);
  const inputSpace = (ctx.inputSpace === 'linear' || ctx.inputSpace === 'rec709' ? ctx.inputSpace : 'srgb') as ColorSpaceName;
  const byId = new Map<string, Layer>();
  for (const raw of composition.layers) {
    byId.set(
      raw.id as string,
      contentAnimated.has(raw.id as string)
        ? animateLayer(raw, (path, type) => {
          const key = `${raw.id as string}::${path}`;
          if (type === 'scalar') {
            const track = tracks.get(key);
            const v = track ? sampleTrack(track, ctx.frame) : null;
            return v !== null && Number.isFinite(v) ? v : null;
          }
          // A typed track whose declared type disagrees with the registry is ignored, never coerced.
          const typed = typedTracks.get(key);
          return typed && typed.valueType === type ? sampleTypedKeys(typed.keys, ctx.frame, type, inputSpace) : null;
        })
        : raw,
    );
  }

  /**
   * Animated graph parameters for one layer at this frame (R5.1): every scalar track at
   * `graph.<nodeId>.<param>` and every typed colour track at the same kind of path. Colour keys of a
   * graph parameter are stored in **linear** light, the graph's working space (its colour parameters
   * are linear RGBA), so they are interpolated without a transfer function.
   */
  const graphPrefix = 'graph.';
  const graphParamValues = (layerId: string): ReadonlyMap<string, number | readonly number[]> => {
    const values = new Map<string, number | readonly number[]>();
    const keyPrefix = `${layerId}::${graphPrefix}`;
    for (const [key, track] of tracks) {
      if (!key.startsWith(keyPrefix)) continue;
      const v = sampleTrack(track, ctx.frame);
      if (v !== null && Number.isFinite(v)) values.set(key.slice(keyPrefix.length), v);
    }
    for (const [key, typed] of typedTracks) {
      if (!key.startsWith(keyPrefix) || typed.valueType !== 'color') continue;
      const c = sampleTypedKeys(typed.keys, ctx.frame, 'color', 'linear');
      if (c !== null) values.set(key.slice(keyPrefix.length), c);
    }
    return values;
  };

  /**
   * Build one layer, or report a hard failure.
   *
   * `BuildOutcome` distinguishes "this layer renders nothing" (null) from "the
   * whole frame cannot be evaluated" (a failure). Collapsing the two — which an
   * earlier version did by casting the failure to `null` — turned a detected cycle
   * into a missing layer and then a `TypeError` three frames later.
   */
  type BuildOutcome = { readonly ok: true; readonly node: SceneNode | null } | { readonly ok: false; readonly failure: EvaluateFailure };

  /**
   * Track mattes (v7, R5.3). `matteDepth > 0` while a matte source is being built: inside it no
   * layer gets a matte of its own (which is what makes matte references acyclic — a matte's matte
   * would otherwise be able to reach back to the layer), and visibility is each layer's own flag
   * only, because the matte root is used whether or not it, or its group, is shown.
   */
  let matteDepth = 0;

  const build = (raw: Layer): BuildOutcome => {
    const outcome = buildBase(raw, false);
    if (!outcome.ok || outcome.node === null || matteDepth > 0) return outcome;
    const layer = byId.get(raw.id as string) ?? raw;
    const matte = layer.matte;
    if (!matte) return outcome;
    const source = byId.get(matte.layerId as string);
    // Validation rejects both; a document that slipped past it draws the layer unmatted.
    if (!source || source.id === layer.id) return outcome;
    matteDepth += 1;
    const built = buildBase(source, true);
    matteDepth -= 1;
    if (!built.ok) return built;
    /**
     * A matte that draws nothing this frame (outside its in/out range, fully transparent, empty)
     * is an empty container: zero alpha and zero luminance, so `alpha`/`luma` hide the layer and the
     * inverted modes show all of it — the same answer the per-pixel rule gives.
     */
    const matteNode: SceneNode = built.node ?? {
      kind: 'group',
      id: source.id as string,
      transform: mat3FromTRS(0, 0, 1, 1, 0),
      opacity: 1,
      blend: 'normal',
      masks: [],
      effects: [],
      children: [],
    };
    return { ok: true, node: { ...outcome.node, matte: { mode: matte.mode, source: matteNode } } as SceneNode };
  };

  const buildBase = (raw: Layer, asMatte: boolean): BuildOutcome => {
    const layer = byId.get(raw.id as string) ?? raw;
    /**
     * In and out points (v5). Outside `[inPoint, outPoint)` the layer does not exist: nothing is
     * resolved, simulated, drawn or reported as skipped, and a group takes its children with it.
     * Checked first so an out-of-range particle layer costs nothing.
     */
    if (!isLayerActiveAt(layer, ctx.frame)) return { ok: true, node: null };
    const resolved = resolveLayer(layer, byId, ctx.frame, tracks);
    const hidden = asMatte ? false : matteDepth > 0 ? !layer.visible : resolved.hidden;
    if (hidden) return { ok: true, node: null };

    ctx.nodeCount.value += 1;
    if (ctx.nodeCount.value > IR_LIMITS.maxNodes) {
      /**
       * The top-level check rejects a composition with too many *direct* layers, but nested
       * compositions multiply: three precomps of 2 000 layers each pass that check and cross the
       * limit here. Each layer past the limit is still reported by id (BUG-04) — a frame that
       * quietly ends at layer 4 096 looks like a rendering bug, not a limit.
       */
      ctx.skipped.push({
        layerId: layer.id as string,
        reason: `This frame already has ${String(IR_LIMITS.maxNodes)} layers, the most one frame can draw, so this layer was left out.`,
      });
      return { ok: true, node: null };
    }

    if (layer.kind === 'particle') {
      const built = buildParticleNode(layer, resolved, {
        frame: ctx.frame,
        simulationStart: layer.inPoint ?? 0,
        fpsNumerator: ctx.fpsNumerator,
        fpsDenominator: ctx.fpsDenominator,
        mode: ctx.evaluationMode,
        tracks,
      });
      if (built.node === null) {
        ctx.skipped.push({ layerId: layer.id as string, reason: built.reason });
        return { ok: true, node: null };
      }
      return { ok: true, node: built.node };
    }

    /**
     * A 3D layer (Stage 10).
     *
     * Placed before the generic path because a 3D layer has no `shape`, `fill` or pixels of its
     * own: its content is the scene, and its *appearance* in the 2D composite comes from the
     * rendered result. Everything 2D about it — transform, opacity, masks, effects, blend — is
     * already resolved into `resolved` above and is passed straight through, which is what lets
     * a 3D layer be animated, masked and blended like any other layer.
     */
    if (layer.kind === 'scene3d') {
      const scene = (layer as { scene?: Parameters<typeof buildScene3DNode>[0]['scene'] }).scene;
      if (!scene) {
        ctx.skipped.push({ layerId: layer.id as string, reason: '3D layer has no scene' });
        return { ok: true, node: null };
      }
      const built = buildScene3DNode({
        scene,
        frame: ctx.frame,
        /**
         * A flat list is what the 3D resolver wants, and the composition's indexed tracks are
         * already scoped to this layer's composition — so flattening here keeps the resolver
         * from needing to know how tracks are indexed.
         */
        tracks: [...tracks.values()],
        layerId: layer.id as string,
        transform: resolved.transform,
        opacity: resolved.opacity,
        blend: BLEND_OF(layer),
        masks: resolveMasks(layer),
        effects: resolveEffects(layer, ctx.frame, tracks),
        width: composition.settings.width,
        height: composition.settings.height,
        images: ctx.imagePixels ?? undefined,
        renders: ctx.scene3dRenders ?? undefined,
        models: ctx.models ?? undefined,
        environments: ctx.environments ?? undefined,
        fpsNumerator: ctx.fpsNumerator,
        fpsDenominator: ctx.fpsDenominator,
        startFrame: layer.startFrame ?? 0,
      });
      if (built.node === null) {
        ctx.skipped.push({ layerId: layer.id as string, reason: built.reason });
        return { ok: true, node: null };
      }
      /**
       * A 3D node whose pixels are still missing is **kept** and **reported**.
       *
       * Kept, because the node is the layer: the panel reads its object/light/camera counts,
       * hit-testing needs its transform, and the graph editor inspects it. Returning `null` here
       * would turn a rendering gap into a document gap and broke twelve tests that quite
       * correctly wanted to see the resolved scene.
       *
       * Reported, because `rendered === null` means this layer will contribute no pixels, and
       * before this the evaluator said nothing at all about it. The consequence was measured:
       * a composition containing one 3D layer exported to a PNG with **one colour** — 2 073 600 px
       * of background — and the job reported `Done`, because `skipped` was empty and the export
       * verifier only learns about omissions through that channel.
       *
       * This is the honest middle: the layer exists, it is included in the frame's node list, and
       * every consumer that reports omissions is told it drew nothing and why.
       */
      if (built.missing && built.missing.length > 0) {
        // Notes about a layer that is drawn (BUG-58): a missing model leaves the rest of the scene.
        ctx.skipped.push({ layerId: layer.id as string, reason: built.missing.join('; '), drawn: true });
      }
      if (built.node.rendered === null) {
        ctx.skipped.push({
          layerId: layer.id as string,
          reason:
            'the 3D scene has no rendered pixels for this frame — the renderer that produces them ' +
            'is not connected to this path, so this layer contributes nothing',
        });
      }
      return { ok: true, node: built.node };
    }

    if (layer.kind === 'text') {
      const built = buildTextNode(layer, resolved, { frame: ctx.frame, tracks, ...(ctx.textUnavailable === undefined ? {} : { textUnavailable: ctx.textUnavailable }) });
      if (built.node === null) {
        ctx.skipped.push({ layerId: layer.id as string, reason: built.reason });
        return { ok: true, node: null };
      }
      if (built.note) ctx.skipped.push({ layerId: layer.id as string, reason: built.note, drawn: true });
      return { ok: true, node: built.node };
    }

    /**
     * A layer whose pixels come from a **graph** instead of an asset.
     *
     * Expressed as an image node on purpose: everything below this point — the layer's
     * transform, opacity, masks, effects, blend — must apply to a graph's output exactly
     * as it applies to a photo, and reusing the image path is what guarantees that
     * rather than describing an intention. The pixels arrive through the same
     * `imagePixels` channel, published by `evaluateGraphPixels` under `graph:<id>`.
     */
    const graphId = (layer as { graphId?: string }).graphId;
    // `text` layers returned above, so every layer reaching here can carry a graph.
    if (typeof graphId === 'string') {
      let pixels: ImagePixel | undefined;
      let reason: string | undefined;
      if (ctx.graphFrame) {
        const localFrame = ctx.frame - (layer.startFrame ?? 0);
        const result = ctx.graphFrame({
          graphId,
          layerId: layer.id as string,
          frame: localFrame,
          seconds: (localFrame * composition.settings.fpsDenominator) / composition.settings.fpsNumerator,
          params: graphParamValues(layer.id as string),
        });
        if (result.ok) pixels = result.pixels;
        else reason = result.reason;
      } else {
        pixels = ctx.imagePixels?.get(`graph:${graphId}`);
      }
      if (!pixels) {
        /**
         * Silence here would be the worst outcome: a layer that suddenly draws nothing,
         * with the graph editor one panel away looking perfectly healthy. The caller
         * knows *why* (it compiled the graph) but the evaluator is where the hole
         * appears, so the reason travels with it.
         */
        ctx.skipped.push({
          layerId: layer.id as string,
          reason: reason ?? ctx.graphReasons.get(graphId) ?? "This layer uses a graph that produced no image for this frame.",
        });
        return { ok: true, node: null };
      }
      const node: ImageNode = {
        kind: 'image',
        id: layer.id as string,
        assetId: `graph:${graphId}`,
        width: pixels.width,
        height: pixels.height,
        pixels: pixels.data,
        ...(pixels.revision === undefined ? {} : { revision: pixels.revision }),
        /**
         * A graph's output is composited **full-frame**. Its targets are graph
         * resolution and its sources are full-frame, so placing it at a smaller rect
         * would letterbox a solid colour instead of showing it.
         */
        rect: { x: 0, y: 0, width: ctx.width, height: ctx.height },
        /**
         * The layer's **own transform** places the output, exactly as it places a photo (R2.2).
         *
         * Until R2 this was the identity, so a graph layer could not be moved, scaled or rotated —
         * the handles wrote a transform nothing read. Applying it naively would have shifted every
         * existing graph layer by whatever position its host layer had (new layers cascade from
         * 120, 100), so the change ships with two guards that keep old work pixel-identical:
         * the v3→v4 migration resets the (previously inert) transform of graph layers to identity,
         * and attaching a graph resets it in the same undo entry. At identity the output is
         * full-frame, which is what every graph layer looked like before.
         */
        transform: resolved.transform,
        opacity: resolved.opacity,
        masks: resolveMasks(layer),
        effects: resolveEffects(layer, ctx.frame, tracks),
        blend: BLEND_OF(layer),
        colourSpace: 'srgb',
      };
      return { ok: true, node };
    }

    if (layer.kind === 'image') {
      const assetId = layer.assetId;
      if (!assetId) {
        // Validation rejects this, so reaching it means a document bypassed
        // validation. Reporting beats drawing a placeholder that looks authored.
        ctx.skipped.push({ layerId: layer.id as string, reason: 'Image layer has no asset reference.' });
        return { ok: true, node: null };
      }
      const declared = ctx.doc.assets?.find((asset) => asset.id === assetId);
      if (!declared) {
        ctx.skipped.push({
          layerId: layer.id as string,
          reason: `Image layer references asset "${assetId}", which is not in the project's assets manifest.`,
        });
        return { ok: true, node: null };
      }
      if (!ctx.imagePixels) {
        ctx.skipped.push({
          layerId: layer.id as string,
          reason: `Image "${declared.name}" was not decoded for this evaluation (no pixel source supplied).`,
        });
        return { ok: true, node: null };
      }
      const pixels = ctx.imagePixels.get(assetId);
      if (!pixels) {
        ctx.skipped.push({
          layerId: layer.id as string,
          reason: `Image "${declared.name}" is missing from storage — re-import the file to restore this layer.`,
        });
        return { ok: true, node: null };
      }
      const width = layer.imageWidth ?? declared.width;
      const height = layer.imageHeight ?? declared.height;
      const node: ImageNode = {
        kind: 'image',
        id: layer.id as string,
        assetId,
        width: pixels.width,
        height: pixels.height,
        pixels: pixels.data,
        ...(pixels.revision === undefined ? {} : { revision: pixels.revision }),
        // The layer places the image at its origin with its own size. Centring it
        // on the transform the author set would make the position control disagree
        // with where the image appears, and the transform is the thing the gizmo
        // drags.
        rect: { x: 0, y: 0, width, height },
        transform: resolved.transform,
        opacity: resolved.opacity,
        masks: resolveMasks(layer),
        effects: resolveEffects(layer, ctx.frame, tracks),
        blend: BLEND_OF(layer),
        colourSpace: declared.colourSpace,
      };
      return { ok: true, node };
    }

    if (layer.kind === 'solid') {
      /**
       * From v5 a solid's colour and size are its own (BUG-11); the migration baked the index hue
       * and 100×100 into every older solid, in the project's input space, so decoding it here gives
       * the same linear colour the Stage 3 path produced. The index fallback remains only for a
       * document that bypassed validation, so evaluation stays total.
       */
      const solid = layer.solid;
      return {
        ok: true,
        node: {
          kind: 'solid-rect',
          id: layer.id as string,
          rect: { x: 0, y: 0, width: solid?.width ?? 100, height: solid?.height ?? 100 },
          transform: resolved.transform,
          paint: {
            kind: 'solid',
            color: solid ? decodeColor(solid.color, ctx.inputSpace) : layerFallbackColor(composition.layers.findIndex((l) => l.id === layer.id)),
          },
          opacity: resolved.opacity,
          masks: resolveMasks(layer),
          effects: resolveEffects(layer, ctx.frame, tracks),
          blend: BLEND_OF(layer),
        } satisfies SolidNode,
      };
    }

    if (layer.kind === 'shape') {
      if (!layer.shape) {
        ctx.skipped.push({ layerId: layer.id as string, reason: 'Shape layer has no geometry.' });
        return { ok: true, node: null };
      }
      const fill = layer.fill ? decodeColor(layer.fill, ctx.inputSpace) : null;
      const stroke = layer.stroke
        ? { color: decodeColor(layer.stroke.color, ctx.inputSpace), width: layer.stroke.width }
        : null;
      if (!fill && (!stroke || stroke.width <= 0)) {
        ctx.skipped.push({ layerId: layer.id as string, reason: 'Shape layer has neither a fill nor a stroke.' });
        return { ok: true, node: null };
      }
      const node: ShapeNode = {
        kind: 'shape',
        id: layer.id as string,
        geometry: toIrGeometry(layer.shape),
        transform: resolved.transform,
        fill,
        stroke,
        opacity: resolved.opacity,
        masks: resolveMasks(layer),
        effects: resolveEffects(layer, ctx.frame, tracks),
        blend: BLEND_OF(layer),
      };
      return { ok: true, node };
    }

    if (layer.kind === 'group') {
      const children: SceneNode[] = [];
      for (const child of childrenOf.get(layer.id as string) ?? []) {
        const built = build(child);
        if (!built.ok) return built;
        if (built.node) children.push(built.node);
      }
      const node: GroupNode = {
        kind: 'group',
        id: layer.id as string,
        // The group's own transform only. Children already carry the accumulated
        // chain, which is what makes a nested group's result identical whether it
        // is flattened or composited through an intermediate target.
        transform: resolved.transform,
        opacity: resolved.ownOpacity,
        blend: BLEND_OF(layer),
        masks: resolveMasks(layer),
        effects: resolveEffects(layer, ctx.frame, tracks),
        children,
      };
      return { ok: true, node };
    }

    // composition-ref
    const targetId = layer.compositionId as string | undefined;
    if (!targetId) {
      ctx.skipped.push({ layerId: layer.id as string, reason: 'Composition reference has no target.' });
      return { ok: true, node: null };
    }
    if (ctx.stack.includes(targetId)) {
      // Validation rejects this, so reaching it means a document bypassed
      // validation. Refusing here is what makes unbounded recursion impossible
      // rather than merely unlikely.
      return {
        ok: false,
        failure: {
          ok: false,
          reason: 'composition-cycle',
          detail: `Composition reference cycle at evaluation: ${[...ctx.stack, targetId].join(' → ')}.`,
        },
      };
    }
    const target = ctx.byComposition.get(targetId);
    if (!target) {
      ctx.skipped.push({
        layerId: layer.id as string,
        reason: `Referenced composition "${targetId}" does not exist.`,
      });
      return { ok: true, node: null };
    }

    // Timing: map the parent's frame into the nested composition's own fps. The
    // mapping is applied to the frame the *child* evaluates, so a 30 fps nested
    // composition inside a 60 fps parent advances one frame every two parent
    // frames instead of sampling a time the child cannot represent.
    //
    // The layer's time offset (v6, R4.4) comes first: the precomp's frame 0 sits at the host's
    // `startFrame`, so moving the layer in time moves its content with it. Before that frame the
    // precomp has not started and the layer draws nothing (it is not an error, so nothing is
    // reported as skipped).
    const localFrame = ctx.frame - (layer.startFrame ?? 0);
    if (localFrame < 0) return { ok: true, node: null };
    const nestedFrame = mapFrame(composition, target, localFrame);
    const nested = evaluateComposition(
      target,
      { ...ctx, frame: nestedFrame, stack: [...ctx.stack, targetId] },
      depth + 1,
    );
    if (!nested.ok) return nested;

    // Placement: the nested result is authored at the target's pixel size and
    // scaled to the reference layer's display size, then transformed. Doing the
    // scale here (not in the renderer) keeps the IR free of a "reference scale".
    const scaleX = (layer.refWidth ?? target.settings.width) / target.settings.width;
    const scaleY = (layer.refHeight ?? target.settings.height) / target.settings.height;
    const placement = multiplyMat3(
      resolved.transform,
      mat3FromTRS(0, 0, scaleX, scaleY, 0),
    );

    return {
      ok: true,
      node: {
      kind: 'composition-ref',
      id: layer.id as string,
      compositionId: targetId,
      transform: placement,
      opacity: resolved.ownOpacity,
      blend: BLEND_OF(layer),
      // A precomp shows its own frame and nothing outside it, as in every compositor: the
      // composition's bounds, in its own pixel space, intersect whatever the layer's masks allow.
      masks: [...resolveMasks(layer), compositionBoundsMask(layer.id as string, target)],
      effects: resolveEffects(layer, ctx.frame, tracks),
      // BUG-23: the nested nodes are evaluated in the target's own pixel space, and both renderers
      // paint a container's children as they are (a group's children already carry the whole
      // chain). So the placement must be folded into every nested node, exactly as a group's
      // transform is; leaving it on the container drew every precomp at the origin, unscaled.
      children: nested.nodes.map((n) => placeNode(n, placement)),
      width: target.settings.width,
      height: target.settings.height,
      },
    };
  };

  const nodes: SceneNode[] = [];
  for (const root of roots) {
    const built = build(root);
    if (!built.ok) return built;
    if (built.node) nodes.push(built.node);
  }
  return { ok: true, nodes: placeDepthLayers(composition, nodes, ctx.skipped) };
}

/** Map a parent frame into a nested composition's timeline, exactly. */
export function mapFrame(parent: Composition, child: Composition, frame: number): number {
  /**
   * BUG-12 (fixed in R3.6): exact rational arithmetic, and the frame whose interval contains the time.
   *
   * Parent frame `f` starts at `f · pd / pn` seconds; the child frame showing then is
   * `⌊f · pd · cn / (pn · cd)⌋`. Two things were wrong before:
   *  - it went through floating-point fps (`30000/1001` is not exact), so equality and rounding
   *    near frame boundaries depended on representation error;
   *  - it rounded to the *nearest* child frame, so a 30 fps precomp in a 60 fps parent showed its
   *    frame 1 at t = 1/60 s, half a frame before that frame begins.
   * Integer target frames are kept: sub-frame placement would make a nested composition depend on
   * a time the document cannot express, and two renderers sampling differently would disagree.
   */
  const { fpsNumerator: pn, fpsDenominator: pd } = parent.settings;
  const { fpsNumerator: cn, fpsDenominator: cd } = child.settings;
  if (pn * cd === cn * pd) return frame;
  return floorDiv(frame * pd * cn, pn * cd);
}

/**
 * `⌊a / b⌋` for non-negative safe integers, exact. The float quotient can land on the integer
 * above when the true quotient is just below it; one correction step each way makes it exact.
 */
export function floorDiv(a: number, b: number): number {
  let q = Math.floor(a / b);
  if (q * b > a) q -= 1;
  else if ((q + 1) * b <= a) q += 1;
  return q;
}

/** Fold a placement into a node and, for containers, everything inside it. */
function placeNode(node: SceneNode, placement: Mat3): SceneNode {
  const transform = multiplyMat3(placement, node.transform);
  if (node.kind === 'group' || node.kind === 'composition-ref') {
    return { ...node, transform, children: node.children.map((c) => placeNode(c, placement)) };
  }
  return { ...node, transform };
}

/** An intersect mask covering a composition's own frame, in its pixel space. */
function compositionBoundsMask(layerId: string, target: Composition): IrMask {
  return {
    id: `${layerId}:bounds`,
    mode: 'intersect',
    inverted: false,
    feather: 0,
    geometry: { kind: 'rect', x: 0, y: 0, width: target.settings.width, height: target.settings.height, cornerRadius: 0 },
  };
}

/**
 * Evaluate one frame of a composition.
 *
 * @param doc            canonical project document (never mutated)
 * @param frame          explicit frame index; must be an integer >= 0
 * @param compositionId  optional selector, defaults to the first composition
 */
/** Shared empty map, so the common no-audio path allocates nothing. */
const EMPTY_BINDING_VALUES: ReadonlyMap<string, number> = new Map();

/**
 * Merge audio-driven values into a track list as constant tracks.
 *
 * ## Why a constant track instead of a new resolution branch
 *
 * The alternative — teaching `resolveTransform` about a second kind of input — would create the
 * second animation mechanism the brief forbids: two sources, two orders, two places a value can
 * come from. Emitting a two-key track that interpolates to a constant value means the resolver's
 * existing `animated` branch produces the binding's number, and every consumer downstream
 * (Inspector readout, keyframe indicators, the renderer) sees an ordinary animated property.
 *
 * ## Precedence
 *
 * `BINDING_OVER_KEYFRAME`: a binding replaces any track already driving the same property. That
 * is a documented decision, not an accident — a binding is a live rule over the whole timeline,
 * and a keyframe authored before it would otherwise silently mask it, making the binding look
 * broken. The reverse (keyframes win) leaves an author hunting for keys they don't remember.
 *
 * `frame + 1` as the second key is enough: the interpolator holds the last value past the end,
 * so two keys describe a constant for all time.
 */
function withBindingValues(
  tracks: readonly Track[],
  values: ReadonlyMap<string, number> | undefined,
  frame: number,
): Track[] {
  if (!values || values.size === 0) return tracks as Track[];
  const overridden = new Set<string>();
  for (const key of values.keys()) {
    const [layerId, property] = splitBindingKey(key);
    if (layerId !== null && property !== null) overridden.add(`${layerId}::${property}`);
  }
  const kept = tracks.filter((t) => !overridden.has(`${t.layerId}::${t.property}`));
  for (const [key, value] of values) {
    const [layerId, property] = splitBindingKey(key);
    if (layerId === null || property === null || !Number.isFinite(value)) continue;
    kept.push({
      layerId,
      property: property as Track['property'],
      keys: [
        { frame: 0, value, interpolation: 'linear' },
        { frame: frame + 1, value, interpolation: 'linear' },
      ],
    });
  }
  return kept;
}

/**
 * The tracks of one composition, narrowed for the resolver.
 *
 * `narrowDocumentTracks` is the single narrowing point. It admits the closed transform union
 * **and** the open `effect.<id>.<param>` family (via `isAnimatableProperty`), and reports
 * anything else as rejected. An earlier version narrowed effect paths a second time here and
 * appended them again, so every effect track reached the index twice (BUG-05); the map
 * collapsed the duplicate, which is why the cost went unnoticed rather than why it was correct.
 * Exported for that regression test only.
 */
export function compositionTrackList(
  raw: readonly { layerId: string; property: string; keys: readonly unknown[] }[],
): readonly Track[] {
  return narrowDocumentTracks(raw).tracks;
}

/** Split `layerId::property`. Layer ids may contain `::`, so the split is at the **last** one. */
function splitBindingKey(key: string): [string | null, string | null] {
  const index = key.lastIndexOf('::');
  if (index <= 0) return [null, null];
  return [key.slice(0, index), key.slice(index + 2)];
}

export function evaluateFrame(
  doc: ProjectDocument,
  frame: number,
  compositionIdOrOptions?: string | EvaluateOptions,
): EvaluateOutcome {
  /**
   * Both call shapes are supported.
   *
   * Every Stage 1–4 caller passes a composition id string, and every one of them
   * keeps working; the options object is additive. Changing the signature outright
   * would have meant touching a hundred call sites and every fixture to gain a
   * parameter most of them do not use.
   */
  const options: EvaluateOptions =
    typeof compositionIdOrOptions === 'string'
      ? { compositionId: compositionIdOrOptions }
      : compositionIdOrOptions ?? {};
  const composition = options.compositionId
    ? doc.compositions.find((c) => (c.id as string) === options.compositionId)
    : doc.compositions[0];

  if (!composition) {
    return { ok: false, reason: 'no-composition', detail: 'The project contains no composition to evaluate.' };
  }
  if (!Number.isInteger(frame) || frame < 0) {
    return { ok: false, reason: 'not-finite', detail: `Frame must be a non-negative integer, received ${String(frame)}.` };
  }

  const s = composition.settings;
  if (s.width > IR_LIMITS.maxDimension || s.height > IR_LIMITS.maxDimension) {
    return {
      ok: false,
      reason: 'oversize',
      detail: `Composition ${String(s.width)}×${String(s.height)} exceeds the ${String(IR_LIMITS.maxDimension)}px limit.`,
    };
  }
  if (composition.layers.length > IR_LIMITS.maxNodes) {
    return {
      ok: false,
      reason: 'too-many-nodes',
      detail: `${String(composition.layers.length)} layers exceeds the ${String(IR_LIMITS.maxNodes)}-node limit.`,
    };
  }

  const colorConfig = doc.settings?.colorConfig;
  if (!colorConfig) {
    // Every document that reached here went through validation or migration, so
    // this is a programming error rather than user input. Reporting it as a typed
    // failure keeps the caller's contract uniform.
    return { ok: false, reason: 'invalid-colour-config', detail: 'Project has no colour configuration; re-open the project to migrate it.' };
  }

  const byComposition = new Map<string, Composition>();
  const tracksByComposition = new Map<string, ReadonlyMap<string, Track>>();
  for (const comp of doc.compositions) {
    byComposition.set(comp.id as string, comp);
    const plain = compositionTrackList(comp.tracks ?? []);
    /**
     * Audio binding values join the track map here, before the resolver ever sees it.
     *
     * A binding is represented as a two-key track (`frame → value` at the current frame and at
     * the next), which interpolates to exactly that constant value. Doing it this way rather
     * than adding a parameter to `resolveTransform` means the resolver keeps one input and one
     * resolution order, and a property driven by audio is indistinguishable from one driven by
     * keyframes at every downstream stage — which is the property the brief asks for.
     */
    const withBindings = withBindingValues(plain, options.bindingValues, frame);
    tracksByComposition.set(comp.id as string, indexTracks(withBindings));
  }

  const ctx: EvalContext = {
    doc,
    frame,
    byComposition,
    tracksByComposition,
    inputSpace: colorConfig.inputSpace,
    stack: [composition.id as string],
    skipped: [],
    nodeCount: { value: 0 },
    imagePixels: options.imagePixels ?? null,
    scene3dRenders: options.scene3dRenders ?? null,
    models: options.models ?? null,
    environments: options.environments ?? null,
    graphReasons: options.graphReasons ?? new Map(),
    graphFrame: options.graphFrame ?? null,
    textUnavailable: options.textUnavailable,
    /**
     * `preview` when unspecified.
     *
     * The default has to be the tier the editor shows, not the cheapest one: a test that does
     * not think about quality should see what the author sees, and an export passes `final`
     * explicitly.
     */
    evaluationMode: options.evaluationMode ?? 'preview',
    bindingValues: options.bindingValues ?? EMPTY_BINDING_VALUES,
    fpsNumerator: composition.settings.fpsNumerator,
    fpsDenominator: composition.settings.fpsDenominator,
    width: composition.settings.width,
    height: composition.settings.height,
  };

  const result = evaluateComposition(composition, ctx, 0);
  if (!result.ok) return result.failure;

  const fps = s.fpsNumerator / s.fpsDenominator;
  const tree = result.nodes;

  // The flat `nodes` array is the Stage 2 projection of the tree. It exists so
  // every Stage 2/3 consumer and baseline keeps working, and the two are asserted
  // to agree in the tests rather than trusted to.
  const evaluated: EvaluatedFrame = {
    irVersion: RENDER_IR_VERSION,
    frame,
    timeSeconds: frame / fps,
    width: s.width,
    height: s.height,
    background: linearFromSrgb(s.background.r, s.background.g, s.background.b, s.background.a),
    nodes: tree,
    tree: tree as readonly SceneNode[],
    color: { workingSpace: colorConfig.workingSpace, outputSpace: colorConfig.outputSpace },
  };

  return { ok: true, frame: evaluated, signature: frameSignature(evaluated), skipped: ctx.skipped };
}

/** Convenience for callers that only need the IR, or null when evaluation fails. */
export const tryEvaluate = (doc: ProjectDocument, frame: number, options?: EvaluateOptions): EvaluatedFrame | null => {
  const r = evaluateFrame(doc, frame, options);
  return r.ok ? r.frame : null;
};

/**
 * Re-exported so the colour decode used for authored values is visible to tests.
 * A layer colour is authored in the project's input space; this is the only
 * direction that matters here.
 */
export const decodeAuthoredColor = (r: number, g: number, b: number, a: number, space: string): { r: number; g: number; b: number; a: number } =>
  space === 'linear' ? { r, g, b, a } : { r: srgbToLinear(r), g: srgbToLinear(g), b: srgbToLinear(b), a };

export { composeTransforms };
