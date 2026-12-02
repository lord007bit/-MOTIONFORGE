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
  type AudioBinding,
  type Composition,
  type DocumentAsset,
  type DocumentTrack,
  type DocumentTypedTrack,
  type Layer,
  type ProjectDocument,
  type Rgba,
  type SolidContent,
  MAX_SOLID_SIZE,
} from '@mf/doc';
import type { IdSource } from '@mf/core';
import { ANIMATABLE_PROPERTIES, resolveTransform, type AnimatableProperty, type Track } from '@mf/anim';
import { defaultGeometry, effectCommands } from './effectCommands.js';
import { addModelObject, addSceneCamera, addSceneLight, addSceneObject } from './scene3dCommands.js';
import { animatedPropertiesOf, animCommands } from './animCommands.js';
import { documentCommands } from './documentCommands.js';
import { dropMattesTo } from './matteCommands.js';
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
  const name = `Solid ${String(existing + 1)}`;
  const next = addLayer(doc, {
    ids,
    compositionId,
    name,
    kind: 'solid',
    transform: plain(80 + (existing % 6) * step, 80 + (existing % 6) * step),
  });
  // The layer's name. This read `next.name` — the *project's* name — so the undo entry said
  // "Add Untitled Project"; invisible until R3.2 put undo labels in the Edit menu.
  return { label: `Add ${name}`, doc: next, layerId: createdIn(next, compositionId) };
}

/** An empty group, to collect layers into with the Parent control or by dragging (R3.4). */
export function createGroupLayer(doc: ProjectDocument, compositionId: string, ids: IdSource): CreatedLayer | null {
  const comp = compositionById(doc, compositionId);
  if (!comp) return null;
  const used = new Set(comp.layers.map((l) => l.name));
  let n = 1;
  while (used.has(`Group ${String(n)}`)) n += 1;
  const name = `Group ${String(n)}`;
  const next = addLayer(doc, { ids, compositionId, name, kind: 'group' });
  return { label: `Add ${name}`, doc: next, layerId: createdIn(next, compositionId) };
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
    next = effectCommands.setLayerGeometry(next, createdId, defaultGeometry(kind));
    next = kind === 'line'
      ? effectCommands.setLayerStroke(next, createdId, { color: { r: 0.95, g: 0.95, b: 0.95, a: 1 }, width: 4 })
      : effectCommands.setLayerFill(next, createdId, { r: 0.85, g: 0.45, b: 0.2, a: 1 });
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
  if (createdId) next = effectCommands.setLayerText(next, createdId, { text: 'Text', fontId: 'noto-sans' });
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
 * A new 3D layer showing an imported model (R6.5): the key light and camera of `create3dLayer`,
 * the model in place of its cube. Refused (null) when the asset is not a model.
 */
export function create3dLayerWithModel(doc: ProjectDocument, compositionId: string, ids: IdSource, asset: DocumentAsset): (CreatedLayer & { readonly objectId: string }) | null {
  const comp = compositionById(doc, compositionId);
  if (!comp || asset.kind !== 'model') return null;
  let next = addLayer(doc, {
    ids,
    compositionId,
    name: asset.name.replace(/\.(glb|gltf)$/i, '') || `3D ${String(comp.layers.length + 1)}`,
    kind: 'scene3d',
    transform: plain(0, 0),
  });
  const createdId = createdIn(next, compositionId);
  if (!createdId) return null;
  const added = addModelObject(next, createdId, asset, ids);
  if ('refused' in added) return null;
  next = addSceneLight(added.doc, createdId, 'directional', ids, [3, 5, 4]).doc;
  next = addSceneCamera(next, createdId, ids).doc;
  return { label: `Place ${asset.name}`, doc: next, layerId: createdId, objectId: added.objectId };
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
    next = effectCommands.createParticleLayer(next, createdId, {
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
export function transformTracks(comp: Composition): Map<string, Track> {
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

/* ------------------------------------------------------------------ *
 * Structure: delete, duplicate, copy/paste, reorder, rename, lock (R3.2)
 *
 * A layer id is referenced from four places, and every structural command keeps all four
 * consistent, because validation rejects a dangling one and the project would fail to load:
 * the composition's tracks, the project's audio bindings, another layer's `parentId`, and
 * another layer's `depthPlacement.targetSceneLayerId`.
 * ------------------------------------------------------------------ */

/** Several created layers (paste, duplicate), to select them. */
export interface CreatedLayers extends LabelledEdit {
  readonly layerIds: readonly string[];
}

/** The ids plus every descendant (a group takes its children with it), in paint order. */
export function withDescendants(comp: Composition, layerIds: readonly string[]): string[] {
  const wanted = new Set(layerIds.filter((id) => comp.layers.some((l) => l.id === id)));
  let grew = true;
  while (grew) {
    grew = false;
    for (const l of comp.layers) {
      if (l.parentId && wanted.has(l.parentId as string) && !wanted.has(l.id as string)) {
        wanted.add(l.id as string);
        grew = true;
      }
    }
  }
  return comp.layers.filter((l) => wanted.has(l.id as string)).map((l) => l.id as string);
}

/** Whether the layer or any ancestor is locked: a locked group protects what it contains. */
export function lockedInChain(comp: Composition, layer: Layer): boolean {
  const guard = new Set<string>();
  let cursor: Layer | undefined = layer;
  while (cursor && !guard.has(cursor.id as string)) {
    if (cursor.locked) return true;
    guard.add(cursor.id as string);
    const parentId: string | null | undefined = cursor.parentId;
    cursor = parentId ? comp.layers.find((l) => l.id === parentId) : undefined;
  }
  return false;
}

export const quoted = (name: string) => `“${name}”`;
export const countLabel = (verb: string, layers: readonly Layer[]) =>
  layers.length === 1 ? `${verb} ${quoted(layers[0]!.name)}` : `${verb} ${String(layers.length)} layers`;

/** The result of a delete, with how many locked layers it left alone (for the notice). */
export interface DeleteResult extends LabelledEdit {
  readonly keptLocked: number;
}

/**
 * Delete layers and everything that refers to them, as one undo entry.
 *
 * A group is deleted with its children. Locked layers — and the contents of a locked group — are
 * kept, and the caller is told how many, so it can say so; if everything asked for is locked the
 * result is `null` with nothing changed.
 */
export function deleteLayers(doc: ProjectDocument, compositionId: string, layerIds: readonly string[]): DeleteResult | null {
  const comp = compositionById(doc, compositionId);
  if (!comp) return null;
  const asked = withDescendants(comp, layerIds);
  const doomed = new Set(asked.filter((id) => !lockedInChain(comp, comp.layers.find((l) => l.id === id)!)));
  const keptLocked = asked.length - doomed.size;
  if (doomed.size === 0) return null;
  const removed = comp.layers.filter((l) => doomed.has(l.id as string));
  // The label names what the user picked, not the children that went with it.
  const picked = removed.filter((l) => layerIds.includes(l.id as string));
  // A layer whose track matte is deleted loses the matte (and is shown whole), rather than
  // pointing at a layer that no longer exists (R5.3).
  const layers = dropMattesTo(comp.layers, doomed)
    .filter((l) => !doomed.has(l.id as string))
    .map((l) => {
      if (!l.depthPlacement || !doomed.has(l.depthPlacement.targetSceneLayerId)) return l;
      const { depthPlacement: _gone, ...rest } = l;
      return rest as Layer;
    });
  const tracks = comp.tracks.filter((t) => !doomed.has(t.layerId as string));
  const typedTracks = withTypedTracks(comp, (comp.typedTracks ?? []).filter((t) => !doomed.has(t.layerId as string)));
  const next: ProjectDocument = {
    ...doc,
    compositions: doc.compositions.map((c) => (c === comp ? { ...comp, layers, tracks, ...typedTracks } : c)),
    ...(doc.audio
      ? { audio: { ...doc.audio, bindings: doc.audio.bindings.filter((b) => !doomed.has(b.layerId)) } }
      : {}),
  };
  return { label: countLabel('Delete', picked.length > 0 ? picked : removed), doc: next, keptLocked };
}

/**
 * Copied layers, held by the app (not the system clipboard) until pasted.
 *
 * A snapshot, not a reference: copying and then editing or deleting the source must not change
 * what is pasted. Tracks and audio bindings travel with their layers, so a pasted layer animates
 * and reacts exactly like the original.
 */
export interface LayerClipboard {
  readonly sourceCompositionId: string;
  /** In paint order, descendants included. */
  readonly layers: readonly Layer[];
  readonly tracks: readonly DocumentTrack[];
  /** Colour and vec2 tracks (v6). */
  readonly typedTracks: readonly DocumentTypedTrack[];
  readonly bindings: readonly AudioBinding[];
}

/**
 * `{ typedTracks }` to spread into a composition: the list, or nothing when it is empty and the
 * composition had none, so "no typed tracks" keeps its one representation (absence).
 */
export function withTypedTracks(comp: Composition, typed: readonly DocumentTypedTrack[]): { typedTracks?: readonly DocumentTypedTrack[] } {
  if (typed.length === 0) return comp.typedTracks === undefined ? {} : { typedTracks: [] };
  return { typedTracks: typed };
}

export function copyLayers(doc: ProjectDocument, compositionId: string, layerIds: readonly string[]): LayerClipboard | null {
  const comp = compositionById(doc, compositionId);
  if (!comp) return null;
  const ids = new Set(withDescendants(comp, layerIds));
  if (ids.size === 0) return null;
  return {
    sourceCompositionId: compositionId,
    layers: comp.layers.filter((l) => ids.has(l.id as string)),
    tracks: comp.tracks.filter((t) => ids.has(t.layerId as string)),
    typedTracks: (comp.typedTracks ?? []).filter((t) => ids.has(t.layerId as string)),
    bindings: (doc.audio?.bindings ?? []).filter((b) => ids.has(b.layerId)),
  };
}

/** Compositions reachable from `from` through composition-ref layers, `from` included. */
function reachableCompositions(doc: ProjectDocument, from: string): Set<string> {
  const seen = new Set<string>();
  const stack = [from];
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    for (const l of compositionById(doc, id)?.layers ?? []) {
      if (l.kind === 'composition-ref' && l.compositionId) stack.push(l.compositionId as string);
    }
  }
  return seen;
}

/** Why a paste was refused, for the notice. */
export interface PasteRefusal {
  readonly refused: string;
}

/**
 * Paste copied layers into a composition with fresh ids, as one undo entry.
 *
 * - Inserted just above `aboveLayerId` (or its group's last descendant) when given, otherwise on
 *   top of the stack.
 * - Parent links inside the clipboard are remapped. A layer whose parent was not copied keeps it
 *   if that group exists in the destination (duplicating a child keeps it in its group), and
 *   otherwise becomes a root layer.
 * - A depth placement is dropped (a scene takes one inserted layer).
 * - A composition reference that would nest a composition inside itself refuses the whole paste,
 *   rather than pasting part of what the user copied.
 */
export function pasteLayers(
  doc: ProjectDocument,
  compositionId: string,
  clip: LayerClipboard,
  ids: IdSource,
  options: { readonly aboveLayerId?: string | null; readonly label?: string; readonly rename?: (name: string) => string } = {},
): CreatedLayers | PasteRefusal | null {
  const comp = compositionById(doc, compositionId);
  if (!comp || clip.layers.length === 0) return null;

  for (const l of clip.layers) {
    if (l.kind === 'composition-ref' && l.compositionId && reachableCompositions(doc, l.compositionId as string).has(compositionId)) {
      return { refused: `${quoted(l.name)} shows the composition you are pasting into, so pasting it here would nest that composition inside itself.` };
    }
  }

  const idMap = new Map<string, string>();
  for (const l of clip.layers) idMap.set(l.id as string, ids.next());
  const destGroups = new Set(comp.layers.filter((l) => l.kind === 'group').map((l) => l.id as string));
  const destLayers = new Set(comp.layers.map((l) => l.id as string));
  const pasted: Layer[] = clip.layers.map((l) => {
    const { depthPlacement: _dropped, parentId, matte, ...rest } = l;
    const parent = parentId ? (idMap.get(parentId as string) ?? (destGroups.has(parentId as string) ? (parentId as string) : null)) : null;
    const isRootOfCopy = !parentId || !idMap.has(parentId as string);
    // A track matte copied with the layer follows the copy; one left behind is kept when it is in
    // the destination composition (duplicate in place) and dropped otherwise (R5.3).
    const matteId = matte ? (idMap.get(matte.layerId as string) ?? (destLayers.has(matte.layerId as string) ? (matte.layerId as string) : null)) : null;
    return {
      ...rest,
      id: idMap.get(l.id as string)! as Layer['id'],
      name: options.rename && isRootOfCopy ? options.rename(l.name) : l.name,
      ...(parent ? { parentId: parent as Layer['id'] } : {}),
      ...(matte && matteId ? { matte: { ...matte, layerId: matteId as Layer['id'] } } : {}),
    } as Layer;
  });

  // Insertion point: after the anchor and its descendants, so a duplicate sits directly above.
  let insertAt = comp.layers.length;
  if (options.aboveLayerId) {
    const block = withDescendants(comp, [options.aboveLayerId]);
    const last = block.length > 0 ? comp.layers.findIndex((l) => l.id === block[block.length - 1]) : -1;
    if (last >= 0) insertAt = last + 1;
  }
  const layers = [...comp.layers.slice(0, insertAt), ...pasted, ...comp.layers.slice(insertAt)];
  const tracks = [
    ...comp.tracks,
    ...clip.tracks.map((t) => ({ ...t, layerId: idMap.get(t.layerId as string)! as DocumentTrack['layerId'] })),
  ];
  const typedTracks = withTypedTracks(comp, [
    ...(comp.typedTracks ?? []),
    ...(clip.typedTracks ?? []).map((t) => ({ ...t, layerId: idMap.get(t.layerId as string)! as DocumentTypedTrack['layerId'] })),
  ]);
  const bindings = clip.bindings.map((b) => ({ ...b, id: ids.next(), layerId: idMap.get(b.layerId)! }));
  const next: ProjectDocument = {
    ...doc,
    compositions: doc.compositions.map((c) => (c === comp ? { ...comp, layers, tracks, ...typedTracks } : c)),
    ...(bindings.length > 0
      ? { audio: { clips: doc.audio?.clips ?? [], bindings: [...(doc.audio?.bindings ?? []), ...bindings] } }
      : {}),
  };
  const roots = pasted.filter((_l, i) => !clip.layers[i]!.parentId || !idMap.has(clip.layers[i]!.parentId as string));
  return {
    label: options.label ?? countLabel('Paste', roots),
    doc: next,
    layerIds: roots.map((l) => l.id as string),
  };
}

/** Duplicate layers directly above themselves, named “… copy”, as one undo entry. */
export function duplicateLayers(doc: ProjectDocument, compositionId: string, layerIds: readonly string[], ids: IdSource): CreatedLayers | PasteRefusal | null {
  const comp = compositionById(doc, compositionId);
  const clip = copyLayers(doc, compositionId, layerIds);
  if (!comp || !clip) return null;
  const roots = clip.layers.filter((l) => !l.parentId || !clip.layers.some((p) => p.id === l.parentId));
  const topmost = roots[roots.length - 1]!;
  return pasteLayers(doc, compositionId, clip, ids, {
    aboveLayerId: topmost.id as string,
    label: countLabel('Duplicate', roots),
    rename: (name) => `${name} copy`,
  });
}

/**
 * Move layers one step up or down the stack among their **siblings** (same parent), as one undo
 * entry. Stepping past an unrelated layer of another group would change nothing on screen, so a
 * step always changes what draws over what. Several selected layers move together and keep their
 * order; at the end of the stack nothing happens.
 */
export function stepLayers(doc: ProjectDocument, compositionId: string, layerIds: readonly string[], direction: 'up' | 'down'): LabelledEdit | null {
  const comp = compositionById(doc, compositionId);
  if (!comp) return null;
  const selected = new Set(layerIds);
  let order = [...comp.layers];
  const sequence = direction === 'up' ? [...order].reverse() : [...order];
  let moved = false;
  for (const layer of sequence) {
    if (!selected.has(layer.id as string)) continue;
    const from = order.indexOf(layer);
    const sameParent = (l: Layer) => (l.parentId ?? null) === (layer.parentId ?? null);
    const step = direction === 'up' ? 1 : -1;
    let j = from + step;
    while (j >= 0 && j < order.length && !sameParent(order[j]!)) j += step;
    if (j < 0 || j >= order.length || selected.has(order[j]!.id as string)) continue;
    const block = withDescendants({ ...comp, layers: order }, [layer.id as string]);
    const blockLayers = order.filter((l) => block.includes(l.id as string));
    const rest = order.filter((l) => !block.includes(l.id as string));
    const target = order[j]!;
    const targetBlock = withDescendants({ ...comp, layers: order }, [target.id as string]);
    let at = rest.indexOf(target);
    if (direction === 'up') at = rest.findIndex((l) => l.id === targetBlock[targetBlock.length - 1]) + 1;
    order = [...rest.slice(0, at), ...blockLayers, ...rest.slice(at)];
    moved = true;
  }
  if (!moved) return null;
  const picked = comp.layers.filter((l) => selected.has(l.id as string));
  return {
    label: countLabel(direction === 'up' ? 'Bring forward' : 'Send backward', picked),
    doc: { ...doc, compositions: doc.compositions.map((c) => (c === comp ? { ...comp, layers: order } : c)) },
  };
}

/**
 * Move layers to just before (`below`) or just after (`above`) a target layer in paint order,
 * keeping their relative order — the drop of a drag in the Layers panel. Parents are unchanged
 * (reparenting is the parent control's job, R3.4); a layer dropped next to an unrelated group's
 * child simply keeps drawing where its own parent draws.
 */
export function moveLayers(
  doc: ProjectDocument,
  compositionId: string,
  layerIds: readonly string[],
  targetId: string,
  position: 'above' | 'below',
): LabelledEdit | null {
  const comp = compositionById(doc, compositionId);
  if (!comp) return null;
  const block = new Set(withDescendants(comp, layerIds));
  if (block.size === 0 || block.has(targetId)) return null;
  const moving = comp.layers.filter((l) => block.has(l.id as string));
  const rest = comp.layers.filter((l) => !block.has(l.id as string));
  const targetIndex = rest.findIndex((l) => l.id === targetId);
  if (targetIndex < 0) return null;
  let at = targetIndex;
  if (position === 'above') {
    const targetBlock = withDescendants({ ...comp, layers: rest }, [targetId]);
    at = rest.findIndex((l) => l.id === targetBlock[targetBlock.length - 1]) + 1;
  }
  const layers = [...rest.slice(0, at), ...moving, ...rest.slice(at)];
  if (layers.every((l, i) => l === comp.layers[i])) return null;
  const picked = moving.filter((l) => layerIds.includes(l.id as string));
  return {
    label: countLabel('Reorder', picked),
    doc: { ...doc, compositions: doc.compositions.map((c) => (c === comp ? { ...comp, layers } : c)) },
  };
}

/** The longest layer name, matching the inline editor's limit. */
export const MAX_LAYER_NAME = 120;

/** Rename a layer. Blank or unchanged names do nothing (the editor then restores the old name). */
export function renameLayer(doc: ProjectDocument, layerId: string, name: string): LabelledEdit | null {
  const next = name.trim().slice(0, MAX_LAYER_NAME);
  for (const comp of doc.compositions) {
    const layer = layerIn(comp, layerId);
    if (!layer) continue;
    if (next.length === 0 || next === layer.name) return null;
    return {
      label: `Rename ${quoted(layer.name)} to ${quoted(next)}`,
      doc: documentCommands.patchLayer(doc, layerId, { name: next }),
    };
  }
  return null;
}

/** Lock or unlock layers, as one undo entry. Layers already in that state are left alone. */
export function setLayersLocked(doc: ProjectDocument, layerIds: readonly string[], locked: boolean): LabelledEdit | null {
  let next = doc;
  const changed: Layer[] = [];
  for (const comp of doc.compositions) {
    for (const layer of comp.layers) {
      if (!layerIds.includes(layer.id as string) || layer.locked === locked) continue;
      next = documentCommands.setLayerLocked(next, layer.id as string, locked);
      changed.push(layer);
    }
  }
  if (changed.length === 0) return null;
  return { label: countLabel(locked ? 'Lock' : 'Unlock', changed), doc: next };
}

/** Show or hide several layers together (the panel's toggle on a multi-selection). */
export function setLayersVisible(doc: ProjectDocument, layerIds: readonly string[], visible: boolean): LabelledEdit | null {
  let next = doc;
  const changed: Layer[] = [];
  for (const comp of doc.compositions) {
    for (const layer of comp.layers) {
      if (!layerIds.includes(layer.id as string) || layer.visible === visible) continue;
      next = documentCommands.setLayerVisibility(next, layer.id as string, visible);
      changed.push(layer);
    }
  }
  if (changed.length === 0) return null;
  return { label: countLabel(visible ? 'Show' : 'Hide', changed), doc: next };
}

/** Replace one layer, wherever it is, keeping every other reference. */
function replaceLayer(doc: ProjectDocument, layerId: string, fn: (l: Layer) => Layer): ProjectDocument {
  return {
    ...doc,
    compositions: doc.compositions.map((c) =>
      c.layers.some((l) => l.id === layerId) ? { ...c, layers: c.layers.map((l) => (l.id === layerId ? fn(l) : l)) } : c,
    ),
  };
}

function findLayer(doc: ProjectDocument, layerId: string): Layer | undefined {
  for (const c of doc.compositions) {
    const l = layerIn(c, layerId);
    if (l) return l;
  }
  return undefined;
}

/**
 * Change a solid's size and/or colour (v5 `solid` content), as one undo entry. Sizes are whole
 * pixels from 1 to `MAX_SOLID_SIZE`; anything else is refused by returning `null` (the field then
 * shows the stored value again). Colour is in the project's input space, as stored.
 */
export function setSolidContent(
  doc: ProjectDocument,
  layerId: string,
  patch: { readonly width?: number; readonly height?: number; readonly color?: Rgba },
): LabelledEdit | null {
  const layer = findLayer(doc, layerId);
  if (!layer || layer.kind !== 'solid' || !layer.solid) return null;
  const okSide = (v: number | undefined) => v === undefined || (Number.isInteger(v) && v >= 1 && v <= MAX_SOLID_SIZE);
  if (!okSide(patch.width) || !okSide(patch.height)) return null;
  const solid: SolidContent = { ...layer.solid, ...patch };
  const c0 = layer.solid.color;
  const c1 = solid.color;
  if (
    solid.width === layer.solid.width && solid.height === layer.solid.height &&
    c0.r === c1.r && c0.g === c1.g && c0.b === c1.b && c0.a === c1.a
  ) return null;
  const what = patch.color && patch.width === undefined && patch.height === undefined ? 'colour' : 'size';
  return { label: `Change ${quoted(layer.name)} ${what}`, doc: replaceLayer(doc, layerId, (l) => ({ ...l, solid })) };
}

/**
 * Set a layer's anchor (v5): the layer-local point its position places and scale and rotation
 * pivot about. As in other compositors, position is left alone, so the artwork moves by the change
 * — the anchor is "which point of the layer sits at the position". (0, 0) removes the field, which
 * is the same as an absent anchor and keeps old documents byte-identical.
 */
export function setLayerAnchor(doc: ProjectDocument, layerId: string, x: number, y: number): LabelledEdit | null {
  const layer = findLayer(doc, layerId);
  if (!layer || !Number.isFinite(x) || !Number.isFinite(y)) return null;
  const now = layer.anchor ?? { x: 0, y: 0 };
  if (now.x === x && now.y === y) return null;
  return {
    label: `Move ${quoted(layer.name)} anchor`,
    doc: replaceLayer(doc, layerId, (l) => {
      if (x === 0 && y === 0) {
        const { anchor: _gone, ...rest } = l;
        return rest as Layer;
      }
      return { ...l, anchor: { x, y } };
    }),
  };
}
