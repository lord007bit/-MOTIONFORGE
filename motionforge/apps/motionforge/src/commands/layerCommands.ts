/**
 * Layer commands (R3.1, ARCH-02).
 *
 * Layer creation and the transform and property edits used to be closures inside `App.tsx`, which
 * could only be exercised through the whole application. They are moved here **unchanged** as
 * pure functions over the document: each takes the document and the composition to act on, and
 * returns the next document with the label for its undo entry (or `null` when there is nothing to
 * do). `App.tsx` keeps only the wiring: read the current document, call one of these, run the
 * result through history, select what was created.
 *
 * Every function takes an explicit `compositionId`. Before R3 these always wrote to the first
 * composition (GAP-03); the caller now passes the active one.
 */
import {
  addLayer,
  DEFAULT_EMITTER,
  DEFAULT_SIMULATION,
  type Composition,
  type Layer,
  type ProjectDocument,
} from '@mf/doc';
import type { IdSource } from '@mf/core';
import { ANIMATABLE_PROPERTIES, resolveTransform, type AnimatableProperty, type Track } from '@mf/anim';
import { defaultGeometry, stage4Commands } from './stage4Commands.js';
import { addSceneCamera, addSceneLight, addSceneObject } from './scene3dCommands.js';
import { animatedPropertiesOf, animCommands } from './animCommands.js';
import { documentCommands } from './documentCommands.js';
import { applyDeltaAboutPivot } from '../features/viewport/gizmo.js';

/** A document edit and the label of its undo entry. */
export interface LabelledEdit {
  readonly label: string;
  readonly doc: ProjectDocument;
}

/** A layer-creating edit, with the id of the layer it made (to select it). */
export interface CreatedLayer extends LabelledEdit {
  readonly layerId: string | null;
}

export type ShapeKind = 'rect' | 'ellipse' | 'polygon' | 'line' | 'path';

/** The transform delta of one gizmo gesture. */
export interface TransformDelta {
  readonly x: number;
  readonly y: number;
  readonly scaleX: number;
  readonly scaleY: number;
  readonly rotationDeg: number;
  readonly pivot?: { readonly x: number; readonly y: number };
}

export function compositionById(doc: ProjectDocument, compositionId: string): Composition | undefined {
  return doc.compositions.find((c) => c.id === compositionId);
}

const layerIn = (comp: Composition | undefined, layerId: string): Layer | undefined =>
  comp?.layers.find((l) => l.id === layerId);

/** The id of the layer `addLayer` just appended to `compositionId`. */
const createdIn = (doc: ProjectDocument, compositionId: string): string | null =>
  (compositionById(doc, compositionId)?.layers.at(-1)?.id as string | undefined) ?? null;

const plain = (x: number, y: number) => ({ x, y, scaleX: 1, scaleY: 1, rotationDeg: 0, opacity: 1 });

/* ------------------------------------------------------------------ *
 * Creation
 * ------------------------------------------------------------------ */

/**
 * A solid layer.
 *
 * The transform is written into the document, not applied at draw time: a new layer would
 * otherwise land at the composition origin, exactly under the previous one. Successive layers
 * cascade, so each new one is visible.
 */
export function createSolidLayer(doc: ProjectDocument, compositionId: string, ids: IdSource): CreatedLayer | null {
  const comp = compositionById(doc, compositionId);
  if (!comp) return null;
  const existing = comp.layers.length;
  const step = 64;
  const next = addLayer(doc, {
    ids,
    compositionId,
    name: `Solid ${String(existing + 1)}`,
    kind: 'solid',
    transform: plain(80 + (existing % 6) * step, 80 + (existing % 6) * step),
  });
  return { label: `Add ${next.name}`, doc: next, layerId: createdIn(next, compositionId) };
}

/**
 * A shape layer of the given kind.
 *
 * Composed from `addLayer` plus `setLayerGeometry`/`setLayerFill`, so shape data goes through the
 * same command the inspector's geometry controls use. A fill (a stroke for a line) is written
 * because a shape with neither draws nothing.
 */
export function createShapeLayer(doc: ProjectDocument, compositionId: string, ids: IdSource, kind: ShapeKind): CreatedLayer | null {
  const comp = compositionById(doc, compositionId);
  if (!comp) return null;
  const existing = comp.layers.length;
  const step = 64;
  const label = kind.charAt(0).toUpperCase() + kind.slice(1);
  let next = addLayer(doc, {
    ids,
    compositionId,
    name: `${label} ${String(existing + 1)}`,
    kind: 'shape',
    transform: plain(120 + (existing % 6) * step, 100 + (existing % 6) * step),
  });
  const createdId = createdIn(next, compositionId);
  if (createdId) {
    next = stage4Commands.setLayerGeometry(next, createdId, defaultGeometry(kind));
    next = kind === 'line'
      ? stage4Commands.setLayerStroke(next, createdId, { color: { r: 0.95, g: 0.95, b: 0.95, a: 1 }, width: 4 })
      : stage4Commands.setLayerFill(next, createdId, { r: 0.85, g: 0.45, b: 0.2, a: 1 });
  }
  return { label: `Add ${label}`, doc: next, layerId: createdId };
}

/**
 * A text layer, placed a third of the way in at a readable size rather than at the origin (text
 * anchored at (0,0) puts its baseline on the top-left corner, so a new user first sees a
 * clipped fragment). The default face is bundled and always loaded.
 */
export function createTextLayer(doc: ProjectDocument, compositionId: string, ids: IdSource): CreatedLayer | null {
  const comp = compositionById(doc, compositionId);
  if (!comp) return null;
  const existing = comp.layers.length;
  const step = 48;
  let next = addLayer(doc, {
    ids,
    compositionId,
    name: `Text ${String(existing + 1)}`,
    kind: 'text',
    transform: plain(
      Math.round(comp.settings.width * 0.12) + (existing % 4) * step,
      Math.round(comp.settings.height * 0.42) + (existing % 4) * step,
    ),
  });
  const createdId = createdIn(next, compositionId);
  if (createdId) next = stage4Commands.setLayerText(next, createdId, { text: 'Text', fontId: 'noto-sans' });
  return { label: 'Add Text', doc: next, layerId: createdId };
}

/**
 * A 3D layer with a cube, a key light and a camera: the smallest scene that shows lighting,
 * shading and depth. An empty 3D layer renders nothing, which reads as a broken feature.
 */
export function create3dLayer(doc: ProjectDocument, compositionId: string, ids: IdSource): CreatedLayer | null {
  const comp = compositionById(doc, compositionId);
  if (!comp) return null;
  let next = addLayer(doc, {
    ids,
    compositionId,
    name: `3D ${String(comp.layers.length + 1)}`,
    kind: 'scene3d',
    transform: plain(0, 0),
  });
  const createdId = createdIn(next, compositionId);
  if (createdId) {
    next = addSceneObject(next, createdId, { primitive: 'box' }, ids).doc;
    next = addSceneLight(next, createdId, 'directional', ids, [3, 5, 4]).doc;
    next = addSceneCamera(next, createdId, ids).doc;
  }
  return { label: 'Add 3D layer', doc: next, layerId: createdId };
}

/**
 * A particle layer, low in the frame and pointing up, with a starting burst: a rate-driven
 * emitter has emitted nothing at frame 0, so without the burst a new layer would draw an empty
 * frame. `seed` is a parameter so the function stays pure; the caller supplies a random one.
 */
export function createParticleLayer(doc: ProjectDocument, compositionId: string, ids: IdSource, seed: number): CreatedLayer | null {
  const comp = compositionById(doc, compositionId);
  if (!comp) return null;
  let next = addLayer(doc, {
    ids,
    compositionId,
    name: `Particles ${String(comp.layers.length + 1)}`,
    kind: 'particle',
    transform: plain(Math.round(comp.settings.width / 2), Math.round(comp.settings.height * 0.8)),
  });
  const createdId = createdIn(next, compositionId);
  if (createdId) {
    next = stage4Commands.createParticleLayer(next, createdId, {
      emitter: { ...DEFAULT_EMITTER, burst: 40, seed },
      simulation: DEFAULT_SIMULATION,
    });
  }
  return { label: 'Add Particle Layer', doc: next, layerId: createdId };
}

/* ------------------------------------------------------------------ *
 * Transform and property edits
 * ------------------------------------------------------------------ */

/** The composition's transform tracks in the shape `resolveTransform` reads. */
function transformTracks(comp: Composition): Map<string, Track> {
  const tracks = new Map<string, Track>();
  for (const t of comp.tracks) {
    if (!(ANIMATABLE_PROPERTIES as readonly string[]).includes(t.property)) continue;
    tracks.set(`${t.layerId}::${t.property}`, { layerId: t.layerId, property: t.property as AnimatableProperty, keys: t.keys });
  }
  return tracks;
}

/**
 * Key the layer's X and Y at `frame`: two tracks, one undo entry, which is what a user means by
 * "key the position".
 */
export function keyPosition(doc: ProjectDocument, compositionId: string, layerId: string, frame: number): LabelledEdit | null {
  const layer = layerIn(compositionById(doc, compositionId), layerId);
  if (!layer) return null;
  const withX = animCommands.setKey(doc, layerId, 'transform.x', { frame, value: layer.transform.x, interpolation: 'bezier' });
  const withY = animCommands.setKey(withX, layerId, 'transform.y', { frame, value: layer.transform.y, interpolation: 'bezier' });
  if (withY === doc) return null;
  return { label: `Key position at ${String(frame)}`, doc: withY };
}

/**
 * Commit one gizmo gesture.
 *
 * The delta is relative to what the user can see, which on an animated property is the resolved
 * value at the playhead. So an animated layer gets keys at the playhead holding the dragged
 * values (the delta can't be folded into a static without moving the whole animation), and an
 * unanimated one has its static moved. Either way it is one undo entry for the whole gesture.
 * Scale and rotate pivot about the gizmo's pivot (R2.3); a parented layer keeps the plain
 * factors, because its transform is not in composition space.
 */
export function commitTransform(
  doc: ProjectDocument,
  compositionId: string,
  layerId: string,
  frame: number,
  delta: TransformDelta,
): LabelledEdit | null {
  const comp = compositionById(doc, compositionId);
  const layer = layerIn(comp, layerId);
  if (!comp || !layer || layer.locked) return null;

  const placeFrom = (current: { x: number; y: number; scaleX: number; scaleY: number; rotationDeg: number }) =>
    delta.pivot && !layer.parentId
      ? applyDeltaAboutPivot(current, delta, delta.pivot)
      : {
          x: current.x + delta.x,
          y: current.y + delta.y,
          scaleX: current.scaleX * delta.scaleX,
          scaleY: current.scaleY * delta.scaleY,
          rotationDeg: current.rotationDeg + delta.rotationDeg,
        };

  const fields: AnimatableProperty[] = ['transform.x', 'transform.y', 'transform.scaleX', 'transform.scaleY', 'transform.rotationDeg'];
  // Only this layer's tracks decide keying (BUG-16).
  const animated = animatedPropertiesOf(comp.tracks, layerId);
  if (fields.some((f) => animated.has(f))) {
    const placed = placeFrom(resolveTransform(layerId, layer.transform, transformTracks(comp), frame));
    let next = doc;
    for (const property of fields) {
      const value = placed[property.split('.')[1] as keyof typeof placed];
      const keyedHere = comp.tracks
        .find((t) => t.layerId === layerId && t.property === property)
        ?.keys.some((k) => k.frame === frame) ?? false;
      next = keyedHere
        ? animCommands.editKeyValue(next, layerId, property, frame, value)
        : animCommands.setKey(next, layerId, property, { frame, value, interpolation: 'linear' });
    }
    return { label: `Transform ${layer.name}`, doc: next };
  }

  const t = layer.transform;
  return {
    label: `Transform ${layer.name}`,
    doc: documentCommands.patchLayer(doc, layerId, { transform: { ...t, ...placeFrom(t) } }),
  };
}

/**
 * Write a transform property at `frame`.
 *
 * Keyed at this frame → edit that key (the key records the static it masks). Animated but not
 * keyed here → add a key, because writing the static would be invisible (the track overrides it
 * on every frame). Not animated → set the static. One undo entry in every case.
 */
export function setPropertyValue(
  doc: ProjectDocument,
  compositionId: string,
  layerId: string,
  frame: number,
  property: AnimatableProperty,
  value: number,
): LabelledEdit | null {
  const comp = compositionById(doc, compositionId);
  const layer = layerIn(comp, layerId);
  if (!comp || !layer) return null;
  const field = property.split('.')[1] as keyof typeof layer.transform;
  const track = comp.tracks.find((t) => t.layerId === layerId && t.property === property);
  const keyedHere = track?.keys.some((k) => k.frame === frame) ?? false;
  if (keyedHere) {
    return { label: `Set ${property} key`, doc: animCommands.editKeyValue(doc, layerId, property, frame, value) };
  }
  if (track) {
    return {
      label: `Key ${property} at ${String(frame)}`,
      doc: animCommands.setKey(doc, layerId, property, { frame, value, interpolation: 'linear' }),
    };
  }
  return {
    label: `Set ${property}`,
    doc: documentCommands.patchLayer(doc, layerId, { transform: { ...layer.transform, [field]: value } }),
  };
}

/**
 * The document during a number-field scrub: the same routing as `setPropertyValue`, without a
 * label, because the caller holds one history gesture open for the whole drag.
 */
export function scrubPropertyValue(
  doc: ProjectDocument,
  compositionId: string,
  layerId: string,
  frame: number,
  property: AnimatableProperty,
  value: number,
): ProjectDocument | null {
  return setPropertyValue(doc, compositionId, layerId, frame, property, value)?.doc ?? null;
}

/**
 * Key or un-key a transform property at `frame`. A new key holds the *resolved* value, so keying
 * an animated property captures what the user sees rather than the static underneath.
 */
export function toggleKeyframe(
  doc: ProjectDocument,
  compositionId: string,
  layerId: string,
  frame: number,
  property: AnimatableProperty,
  exists: boolean,
): LabelledEdit | null {
  const comp = compositionById(doc, compositionId);
  const layer = layerIn(comp, layerId);
  if (!comp || !layer) return null;
  if (exists) return { label: `Remove ${property} key`, doc: animCommands.removeKey(doc, layerId, property, frame) };
  const resolved = resolveTransform(layerId, layer.transform, transformTracks(comp), frame);
  const value = resolved[property.split('.')[1] as keyof typeof resolved];
  return {
    label: `Set ${property} key`,
    doc: animCommands.setKey(doc, layerId, property, { frame, value, interpolation: 'linear' }),
  };
}

/** Show or hide a layer, as one undo entry named after what happened. */
export function toggleVisibility(doc: ProjectDocument, layerId: string): LabelledEdit | null {
  for (const comp of doc.compositions) {
    const layer = layerIn(comp, layerId);
    if (layer) {
      return {
        label: layer.visible ? `Hide ${layer.name}` : `Show ${layer.name}`,
        doc: documentCommands.toggleLayerVisibility(doc, layerId),
      };
    }
  }
  return null;
}
