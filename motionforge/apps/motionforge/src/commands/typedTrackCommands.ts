/**
 * Commands for colour and vec2 animation (R4.3, schema v6 typed tracks).
 *
 * Pure `ProjectDocument → ProjectDocument`, returning the **same document** when nothing changes,
 * like every other command module, so a no-op never becomes an undo entry.
 *
 * ## Why typed keys need no `restore`
 *
 * A scalar key can be written by an edit made at an unkeyed frame, and then has to remember what
 * the static value was (`restore`). Typed keys are never written that way: keying a typed property
 * leaves its authored (static) value alone, and an edit while it is animated writes a key, never
 * the static. Removing the last key therefore shows the authored value again, exactly as it was
 * before the property was animated, with nothing to remember.
 */
import type { Composition, DocumentTypedKeyframe, DocumentTypedTrack, Layer, ProjectDocument } from '@mf/doc';
import { sameValue, sampleTypedKeys, type PropertySpec, type PropertyValue } from '@mf/anim';
import { layerPropertySpecIn } from './layerProperties.js';

type Typed = 'color' | 'vec2';

interface Located {
  readonly comp: Composition;
  readonly layer: Layer;
  readonly valueType: Typed;
  readonly track: DocumentTypedTrack | undefined;
  readonly spec: PropertySpec;
}

/**
 * The composition and layer, and the property's type, when `path` is a typed registry property of
 * the layer — including its graph's colour parameters (R5.5; BUG-40: these were refused).
 */
function locate(doc: ProjectDocument, layerId: string, path: string): Located | null {
  for (const comp of doc.compositions) {
    const layer = comp.layers.find((l) => l.id === layerId);
    if (!layer) continue;
    const spec = layerPropertySpecIn(doc, layer, path);
    if (!spec || spec.type === 'scalar') return null;
    const track = comp.typedTracks?.find((t) => t.layerId === layerId && t.property === path);
    return { comp, layer, valueType: spec.type, track, spec };
  }
  return null;
}

const validValue = (value: PropertyValue, type: Typed): value is readonly number[] =>
  Array.isArray(value) &&
  value.length === (type === 'color' ? 4 : 2) &&
  value.every((v) => Number.isFinite(v) && (type !== 'color' || (v >= 0 && v <= 1)));

/** Replace (or add, or remove when `keys` is empty) the track, keeping every other track's order. */
function writeTrack(doc: ProjectDocument, at: Located, path: string, keys: readonly DocumentTypedKeyframe[]): ProjectDocument {
  const others = (at.comp.typedTracks ?? []).filter((t) => !(t.layerId === at.layer.id && t.property === path));
  let typedTracks: readonly DocumentTypedTrack[];
  if (keys.length === 0) typedTracks = others;
  else {
    const next: DocumentTypedTrack = { layerId: at.layer.id, property: path, valueType: at.valueType, keys };
    typedTracks = at.track
      ? (at.comp.typedTracks ?? []).map((t) => (t === at.track ? next : t))
      : [...others, next];
  }
  const comp: Composition = typedTracks.length > 0
    ? { ...at.comp, typedTracks }
    : (() => {
      const { typedTracks: _gone, ...rest } = at.comp;
      return rest as Composition;
    })();
  return { ...doc, compositions: doc.compositions.map((c) => (c === at.comp ? comp : c)) };
}

const sameKey = (a: DocumentTypedKeyframe, b: DocumentTypedKeyframe): boolean =>
  a.frame === b.frame && a.interpolation === b.interpolation && sameValue(a.value, b.value) && JSON.stringify(a.ease) === JSON.stringify(b.ease);

export const typedTrackCommands = {
  /** Insert or replace the key at `key.frame`. */
  setKey(doc: ProjectDocument, layerId: string, path: string, key: DocumentTypedKeyframe): ProjectDocument {
    const at = locate(doc, layerId, path);
    if (!at || !Number.isInteger(key.frame) || !validValue(key.value, at.valueType)) return doc;
    const keys = at.track?.keys ?? [];
    const existing = keys.find((k) => k.frame === key.frame);
    if (existing && sameKey(existing, key)) return doc;
    const next = [...keys.filter((k) => k.frame !== key.frame), key].sort((a, b) => a.frame - b.frame);
    return writeTrack(doc, at, path, next);
  },

  /**
   * Key the property at `frame` with the value it shows there (animated or static): what a
   * stopwatch click means. Interpolation follows the key before it, or `linear` for the first.
   */
  keyCurrentValue(doc: ProjectDocument, layerId: string, path: string, frame: number, inputSpace: 'srgb' | 'linear' | 'rec709' = 'srgb'): ProjectDocument {
    const at = locate(doc, layerId, path);
    if (!at) return doc;
    const value = currentTypedValue(at, path, frame, inputSpace);
    if (!value) return doc;
    const before = [...(at.track?.keys ?? [])].reverse().find((k) => k.frame < frame);
    return typedTrackCommands.setKey(doc, layerId, path, {
      frame,
      value,
      interpolation: before?.interpolation ?? 'linear',
      ...(before?.ease ? { ease: before.ease } : {}),
    });
  },

  /**
   * An edit from the Inspector: on an animated property it sets (or adds) the key at `frame`; on an
   * unanimated one it changes the authored value through the registry.
   */
  editValue(doc: ProjectDocument, layerId: string, path: string, frame: number, value: PropertyValue): ProjectDocument {
    const at = locate(doc, layerId, path);
    if (!at || !validValue(value, at.valueType)) return doc;
    if (at.track) {
      const existing = at.track.keys.find((k) => k.frame === frame);
      const before = [...at.track.keys].reverse().find((k) => k.frame < frame);
      return typedTrackCommands.setKey(doc, layerId, path, existing
        ? { ...existing, value }
        : { frame, value, interpolation: before?.interpolation ?? 'linear', ...(before?.ease ? { ease: before.ease } : {}) });
    }
    const layer = at.spec.write(at.layer, value);
    if (layer === at.layer) return doc;
    return {
      ...doc,
      compositions: doc.compositions.map((c) => (c === at.comp ? { ...c, layers: c.layers.map((l) => (l === at.layer ? layer : l)) } : c)),
    };
  },

  removeKey(doc: ProjectDocument, layerId: string, path: string, frame: number): ProjectDocument {
    const at = locate(doc, layerId, path);
    if (!at?.track || !at.track.keys.some((k) => k.frame === frame)) return doc;
    return writeTrack(doc, at, path, at.track.keys.filter((k) => k.frame !== frame));
  },

  /** Move keys by whole frames; refused (same document) when a moved key would land on one that stays. */
  moveKeys(doc: ProjectDocument, layerId: string, path: string, frames: readonly number[], delta: number): ProjectDocument {
    const at = locate(doc, layerId, path);
    if (!at?.track || delta === 0 || frames.length === 0 || !Number.isInteger(delta)) return doc;
    const moving = new Set(frames);
    if (!at.track.keys.some((k) => moving.has(k.frame))) return doc;
    const staying = new Set(at.track.keys.filter((k) => !moving.has(k.frame)).map((k) => k.frame));
    if (frames.some((f) => staying.has(f + delta))) return doc;
    const keys = at.track.keys
      .map((k) => (moving.has(k.frame) ? { ...k, frame: k.frame + delta } : k))
      .sort((a, b) => a.frame - b.frame);
    return writeTrack(doc, at, path, keys);
  },

  /** Remove the whole track: the property shows its authored value again. */
  clearTrack(doc: ProjectDocument, layerId: string, path: string): ProjectDocument {
    const at = locate(doc, layerId, path);
    if (!at?.track) return doc;
    return writeTrack(doc, at, path, []);
  },
};

function currentTypedValue(at: Located, _path: string, frame: number, inputSpace: 'srgb' | 'linear' | 'rec709'): readonly number[] | null {
  // A graph colour's keys are linear whatever the project's input space (ADR-0018).
  if (at.track) return sampleTypedKeys(at.track.keys, frame, at.valueType, at.spec.colorSpace ?? inputSpace);
  const v = at.spec.read(at.layer);
  return Array.isArray(v) ? v : null;
}
