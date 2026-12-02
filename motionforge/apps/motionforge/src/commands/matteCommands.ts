/**
 * Track-matte commands (R5.3).
 *
 * A layer's matte is another layer of the same composition (`Layer.matte`, schema v7). Setting one
 * also hides the matte layer — in After Effects' sense, a matte is a stencil, not something that
 * draws itself — and clearing it shows the matte layer again unless another layer still uses it.
 *
 * Every command that removes or moves layers must keep `matte.layerId` pointing at a layer of the
 * same composition, because the validator rejects a dangling reference: `dropMattesTo` is the
 * shared helper for that (delete, ungroup), paste remaps it, and precompose refuses to split a
 * matte from the layer it mattes.
 */
import type { Layer, ProjectDocument, TrackMatte, TrackMatteMode } from '@mf/doc';

export const TRACK_MATTE_MODES: readonly { readonly mode: TrackMatteMode; readonly label: string; readonly description: string }[] = Object.freeze([
  { mode: 'alpha', label: 'Alpha matte', description: 'Shown where the matte layer is opaque.' },
  { mode: 'alpha-inverted', label: 'Alpha inverted', description: 'Shown where the matte layer is transparent.' },
  { mode: 'luma', label: 'Luma matte', description: 'Shown where the matte layer is bright.' },
  { mode: 'luma-inverted', label: 'Luma inverted', description: 'Shown where the matte layer is dark.' },
]);

const isMode = (mode: string): mode is TrackMatteMode => TRACK_MATTE_MODES.some((m) => m.mode === mode);

function withoutMatte(layer: Layer): Layer {
  const { matte: _gone, ...rest } = layer;
  return rest as Layer;
}

/** Layers whose matte points at one of `removed`, without that matte. Unchanged array if none. */
export function dropMattesTo(layers: readonly Layer[], removed: ReadonlySet<string>): readonly Layer[] {
  if (!layers.some((l) => l.matte && removed.has(l.matte.layerId as string))) return layers;
  return layers.map((l) => (l.matte && removed.has(l.matte.layerId as string) ? withoutMatte(l) : l));
}

/** The layers that could be `layerId`'s matte: every other layer of its composition. */
export function matteCandidates(doc: ProjectDocument, layerId: string): readonly Layer[] {
  const comp = doc.compositions.find((c) => c.layers.some((l) => l.id === layerId));
  return comp ? comp.layers.filter((l) => l.id !== layerId) : [];
}

/**
 * Set (`matte` non-null) or clear `layerId`'s track matte, as one edit.
 *
 * Setting hides the matte layer. Clearing — or switching to another matte layer — shows the old
 * matte layer again when nothing else uses it as a matte, so trying a matte and taking it back
 * leaves the composition as it was. Invalid requests (self, another composition, unknown mode)
 * return `doc` unchanged.
 */
export function setLayerMatte(doc: ProjectDocument, layerId: string, matte: { readonly layerId: string; readonly mode: string } | null): ProjectDocument {
  const comp = doc.compositions.find((c) => c.layers.some((l) => l.id === layerId));
  if (!comp) return doc;
  const layer = comp.layers.find((l) => l.id === layerId)!;
  if (matte) {
    if (matte.layerId === layerId || !isMode(matte.mode)) return doc;
    if (!comp.layers.some((l) => l.id === matte.layerId)) return doc;
    if (layer.matte && layer.matte.layerId === matte.layerId && layer.matte.mode === matte.mode) return doc;
  } else if (!layer.matte) {
    return doc;
  }
  const previous = layer.matte?.layerId as string | undefined;
  const nextMatte: TrackMatte | null = matte ? { layerId: matte.layerId as TrackMatte['layerId'], mode: matte.mode as TrackMatteMode } : null;
  let layers = comp.layers.map((l) => (l.id === layerId ? (nextMatte ? { ...l, matte: nextMatte } : withoutMatte(l)) : l));
  // The old matte layer is shown again if it no longer mattes anything.
  if (previous !== undefined && previous !== nextMatte?.layerId && !layers.some((l) => l.matte?.layerId === previous)) {
    layers = layers.map((l) => (l.id === previous && !l.visible ? { ...l, visible: true } : l));
  }
  // The new matte layer is a stencil: it stops drawing itself.
  if (nextMatte) layers = layers.map((l) => (l.id === nextMatte.layerId && l.visible ? { ...l, visible: false } : l));
  return { ...doc, compositions: doc.compositions.map((c) => (c === comp ? { ...comp, layers } : c)) };
}
