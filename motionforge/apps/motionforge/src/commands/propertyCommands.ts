/**
 * Every registry property, keyed and edited the same way (R4.2).
 *
 * The property tree, and any editor that writes an animatable property, go through this module, so
 * the rules are the same for a position, an effect parameter and a fill colour:
 *
 * - **Stopwatch on** keys the value the property shows at the playhead.
 * - **Stopwatch off** removes every key and keeps the value shown at the playhead as the authored
 *   value, as After Effects does, so turning animation off never makes the layer jump.
 * - **An edit** on an animated property writes a key at the playhead (editing the key there if one
 *   exists). On an unanimated property it changes the authored value. One undo entry either way.
 *
 * Scalar properties live in `Composition.tracks` (`animCommands`); colour and vec2 ones live in
 * `Composition.typedTracks` (`typedTrackCommands`, schema v6). This module is where the two meet,
 * and callers never need to know which kind a property is.
 */
import type { ColorSpaceName, Composition, DocumentKeyframe, Layer, ProjectDocument } from '@mf/doc';
import { animateLayer, propertiesOf, propertySpec, sameValue, sampleKeys, sampleTypedKeys, type PropertySpec, type PropertyValue } from '@mf/anim';
import { animCommands } from './animCommands.js';
import { typedTrackCommands } from './typedTrackCommands.js';
import { layerPropertySpecIn } from './layerProperties.js';
import { compositionById, type LabelledEdit } from './layerCommands.js';

/** One row of the property tree: a registry property with its state at the playhead. */
export interface PropertyRow {
  readonly spec: PropertySpec;
  /** What the property shows at the playhead (animated or authored). */
  readonly value: PropertyValue;
  readonly animated: boolean;
  readonly keyedHere: boolean;
  /** Key frames, ascending; empty when not animated. */
  readonly keyFrames: readonly number[];
  readonly previousKey: number | null;
  readonly nextKey: number | null;
}

/** A property tree group (Transform, Solid, Mask 1, Gaussian Blur…), in registry order. */
export interface PropertyGroup {
  readonly id: string;
  readonly label: string;
  readonly rows: readonly PropertyRow[];
  readonly animated: boolean;
}

const inputSpaceOf = (doc: ProjectDocument): ColorSpaceName => doc.settings.colorConfig.inputSpace;

function keyFramesOf(comp: Composition, layerId: string, spec: PropertySpec): readonly number[] {
  if (spec.type === 'scalar') {
    return comp.tracks.find((t) => t.layerId === layerId && t.property === spec.path)?.keys.map((k) => k.frame) ?? [];
  }
  return comp.typedTracks?.find((t) => t.layerId === layerId && t.property === spec.path)?.keys.map((k) => k.frame) ?? [];
}

/** The value `spec` shows on `layer` at `frame`, animated or authored. */
export function propertyValueAt(doc: ProjectDocument, comp: Composition, layer: Layer, spec: PropertySpec, frame: number): PropertyValue {
  if (spec.type === 'scalar') {
    const track = comp.tracks.find((t) => t.layerId === layer.id && t.property === spec.path);
    const v = track && track.keys.length > 0 ? sampleKeys(track.keys, frame) : null;
    if (v !== null && Number.isFinite(v)) return v;
  } else {
    const track = comp.typedTracks?.find((t) => t.layerId === layer.id && t.property === spec.path && t.valueType === spec.type);
    const v = track ? sampleTypedKeys(track.keys, frame, spec.type, spec.colorSpace ?? inputSpaceOf(doc)) : null;
    if (v) return v;
  }
  return spec.read(layer) ?? spec.defaultValue;
}

/** The property tree for one layer at `frame`: every registry property, grouped. */
export function propertyGroups(doc: ProjectDocument, comp: Composition, layer: Layer, frame: number): readonly PropertyGroup[] {
  const groups: { id: string; label: string; rows: PropertyRow[] }[] = [];
  for (const spec of propertiesOf(layer)) {
    let group = groups.find((g) => g.id === spec.groupId);
    if (!group) {
      group = { id: spec.groupId, label: spec.group, rows: [] };
      groups.push(group);
    }
    const keyFrames = keyFramesOf(comp, layer.id as string, spec);
    group.rows.push({
      spec,
      value: propertyValueAt(doc, comp, layer, spec, frame),
      animated: keyFrames.length > 0,
      keyedHere: keyFrames.includes(frame),
      keyFrames,
      previousKey: [...keyFrames].reverse().find((f) => f < frame) ?? null,
      nextKey: keyFrames.find((f) => f > frame) ?? null,
    });
  }
  return groups.map((g) => ({ ...g, animated: g.rows.some((r) => r.animated) }));
}

function locate(doc: ProjectDocument, compositionId: string, layerId: string, path: string) {
  const comp = compositionById(doc, compositionId);
  const layer = comp?.layers.find((l) => l.id === layerId);
  const spec = layer ? layerPropertySpecIn(doc, layer, path) : null;
  return comp && layer && spec ? { comp, layer, spec } : null;
}

/** Write the authored value through the registry; the same document when nothing changes. */
function writeAuthored(doc: ProjectDocument, comp: Composition, layer: Layer, spec: PropertySpec, value: PropertyValue): ProjectDocument {
  const next = spec.write(layer, value);
  if (next === layer) return doc;
  return {
    ...doc,
    compositions: doc.compositions.map((c) => (c === comp ? { ...c, layers: c.layers.map((l) => (l === layer ? next : l)) } : c)),
  };
}

/**
 * The value within the property's range: each component clamped to `min`/`max`, `null` when any
 * component is not finite. The registry's ranges are the validator's, so a clamped value always
 * keeps the document valid (the property-registry tests check that they agree).
 */
export function clampToSpec(spec: PropertySpec, value: PropertyValue, layer?: Layer): PropertyValue | null {
  // A range that depends on the layer's other values (levels black < white) narrows min..max.
  const live = layer && spec.boundsOn ? spec.boundsOn(layer) : null;
  const lo = live && live.min <= live.max ? live.min : spec.min;
  const hi = live && live.min <= live.max ? live.max : spec.max;
  const clamp = (v: number) => Math.min(hi ?? Infinity, Math.max(lo ?? -Infinity, v));
  if (typeof value === 'number') return Number.isFinite(value) ? clamp(value) : null;
  if (!value.every((v) => Number.isFinite(v))) return null;
  // Colour channels have their own fixed range; only scalar and vec2 ranges come from the spec.
  return spec.type === 'color' ? value.map((v) => Math.min(1, Math.max(0, v))) : value.map(clamp);
}

const edit = (label: string, before: ProjectDocument, after: ProjectDocument): LabelledEdit | null => (after === before ? null : { label, doc: after });

/**
 * The layer as it looks at `frame`: every animated non-transform property replaced by its value
 * there. Editors that show content values (effects, masks, fill, text) read this, so an animated
 * property shows what is on screen rather than the authored value hidden behind its keys.
 */
export function layerAtFrame(doc: ProjectDocument, comp: Composition, layer: Layer, frame: number): Layer {
  return animateLayer(layer, (path) => {
    const spec = propertySpec(layer, path);
    if (!spec || keyFramesOf(comp, layer.id as string, spec).length === 0) return null;
    return propertyValueAt(doc, comp, layer, spec, frame);
  });
}

/**
 * Turn a static edit into keys where it touched animated properties (R4.2).
 *
 * The panels that predate the registry (effects, masks, shape, text) write the authored values with
 * their own commands. On an animated property that write is invisible, because the keys override
 * it on every frame. So, for every layer the edit changed and every registry property of it that
 * is animated:
 * - the authored value is put back as it was, and
 * - the new value is keyed at `frame`, unless it equals what the property already showed there.
 *   A panel that rebuilt a whole object from the layer's value at the playhead passes the shown values back
 *   unchanged, and these are not edits.
 *
 * Unanimated properties keep the static edit. Returns `after` itself when nothing was animated.
 */
export function keyAnimatedChanges(before: ProjectDocument, after: ProjectDocument, frame: number): ProjectDocument {
  if (after === before) return after;
  let out = after;
  for (const comp of before.compositions) {
    const afterComp = after.compositions.find((c) => c.id === comp.id);
    if (!afterComp || afterComp === comp) continue;
    const animatedLayers = new Set([
      ...comp.tracks.map((t) => t.layerId as string),
      ...(comp.typedTracks ?? []).map((t) => t.layerId as string),
    ]);
    for (const oldLayer of comp.layers) {
      if (!animatedLayers.has(oldLayer.id as string)) continue;
      const newLayer = afterComp.layers.find((l) => l.id === oldLayer.id);
      if (!newLayer || newLayer === oldLayer) continue;
      for (const spec of propertiesOf(newLayer)) {
        if (spec.groupId === 'transform' && spec.path !== 'anchor') continue; // the transform has its own path
        if (keyFramesOf(comp, oldLayer.id as string, spec).length === 0) continue;
        const was = spec.read(oldLayer);
        const now = spec.read(newLayer);
        if (was === null || now === null || sameValue(was, now)) continue;
        // Put the authored value back…
        const current = compositionById(out, comp.id as string)!;
        const layerNow = current.layers.find((l) => l.id === oldLayer.id)!;
        out = writeAuthored(out, current, layerNow, spec, was);
        // …and key the edit. \`setValue\` refuses a value equal to the one shown at the playhead,
        // which is what keeps an object rebuilt from shown values from adding keys.
        const keyed = propertyCommands.setValue(out, comp.id as string, oldLayer.id as string, spec.path, frame, now);
        if (keyed) out = keyed.doc;
      }
    }
  }
  return out;
}

/** Does the property have keys? (Callers that keep their own command for static edits ask this.) */
export function propertyIsAnimated(doc: ProjectDocument, compositionId: string, layerId: string, path: string): boolean {
  const at = locate(doc, compositionId, layerId, path);
  return at ? keyFramesOf(at.comp, layerId, at.spec).length > 0 : false;
}

export const propertyCommands = {
  /** Add a key at `frame` holding the value shown there, or remove the key at `frame`. */
  toggleKey(doc: ProjectDocument, compositionId: string, layerId: string, path: string, frame: number): LabelledEdit | null {
    const at = locate(doc, compositionId, layerId, path);
    if (!at || at.layer.locked) return null;
    const { comp, layer, spec } = at;
    const keyed = keyFramesOf(comp, layerId, spec).includes(frame);
    if (keyed) {
      const next = spec.type === 'scalar'
        ? animCommands.removeKey(doc, layerId, path, frame)
        : typedTrackCommands.removeKey(doc, layerId, path, frame);
      return edit(`Remove ${spec.label} key at ${String(frame)}`, doc, next);
    }
    const value = propertyValueAt(doc, comp, layer, spec, frame);
    let next: ProjectDocument;
    if (spec.type === 'scalar') {
      const key: DocumentKeyframe = { frame, value: value as number, interpolation: 'linear' };
      next = animCommands.setKey(doc, layerId, path, key);
    } else {
      next = typedTrackCommands.keyCurrentValue(doc, layerId, path, frame, inputSpaceOf(doc));
    }
    return edit(`Key ${spec.label} at ${String(frame)}`, doc, next);
  },

  /** Stopwatch: animate from the playhead, or stop animating and keep the value shown there. */
  setAnimated(doc: ProjectDocument, compositionId: string, layerId: string, path: string, frame: number, animated: boolean): LabelledEdit | null {
    const at = locate(doc, compositionId, layerId, path);
    if (!at || at.layer.locked) return null;
    const { comp, layer, spec } = at;
    const isAnimated = keyFramesOf(comp, layerId, spec).length > 0;
    if (animated === isAnimated) return null;
    if (animated) return propertyCommands.toggleKey(doc, compositionId, layerId, path, frame);
    const shown = propertyValueAt(doc, comp, layer, spec, frame);
    const cleared = spec.type === 'scalar'
      ? animCommands.clearTrack(doc, layerId, path)
      : typedTrackCommands.clearTrack(doc, layerId, path);
    const clearedComp = compositionById(cleared, compositionId)!;
    const clearedLayer = clearedComp.layers.find((l) => l.id === layerId)!;
    return edit(`Stop animating ${spec.label}`, doc, writeAuthored(cleared, clearedComp, clearedLayer, spec, shown));
  },

  /** An edit at `frame`: keys an animated property, changes an unanimated one's authored value. */
  setValue(doc: ProjectDocument, compositionId: string, layerId: string, path: string, frame: number, raw: PropertyValue): LabelledEdit | null {
    const at = locate(doc, compositionId, layerId, path);
    if (!at || at.layer.locked) return null;
    const { comp, layer, spec } = at;
    const frames = keyFramesOf(comp, layerId, spec);
    // Unanimated, the authored value is written and must satisfy the validator against the other
    // authored values; animated, a key is written and is held against what is on screen there.
    const clamped = clampToSpec(spec, raw, frames.length === 0 ? layer : layerAtFrame(doc, comp, layer, frame));
    if (clamped === null) return null;
    const value = clamped;
    if (sameValue(propertyValueAt(doc, comp, layer, spec, frame), value)) return null;
    if (frames.length === 0) return edit(`Set ${spec.label}`, doc, writeAuthored(doc, comp, layer, spec, value));
    if (spec.type !== 'scalar') return edit(`Key ${spec.label} at ${String(frame)}`, doc, typedTrackCommands.editValue(doc, layerId, path, frame, value));
    if (typeof value !== 'number') return null;
    if (frames.includes(frame)) return edit(`Set ${spec.label} key`, doc, animCommands.editKeyValue(doc, layerId, path, frame, value));
    return edit(`Key ${spec.label} at ${String(frame)}`, doc, animCommands.setKey(doc, layerId, path, { frame, value, interpolation: 'linear' }));
  },
};
