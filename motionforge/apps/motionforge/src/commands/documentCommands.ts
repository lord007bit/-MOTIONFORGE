/**
 * Document commands.
 *
 * Every change to the canonical document goes through one of these. They are
 * pure `ProjectDocument → ProjectDocument` functions, which is what makes them
 * undoable without snapshots of UI state and testable without a browser.
 *
 * Why this file exists at all: the Stage 2 inspector noted that an interactive
 * control without a command path would be "exactly the fake control the brief
 * forbids". Layer visibility was such a control. It now has a command.
 */
import { addLayer, type Layer, type ProjectDocument } from '@mf/doc';
import type { IdSource } from '@mf/core';

/** Apply `fn` to the composition that `layerId` belongs to. */
function mapLayer(
  doc: ProjectDocument,
  layerId: string,
  fn: (layer: Layer) => Layer,
): ProjectDocument {
  let changed = false;
  const compositions = doc.compositions.map((comp) => {
    const index = comp.layers.findIndex((l) => l.id === layerId);
    if (index < 0) return comp;
    const layers = comp.layers.map((l, i) => (i === index ? fn(l) : l));
    changed = true;
    return { ...comp, layers };
  });
  // Returning the same reference for a no-op keeps undo history from filling up
  // with entries that change nothing.
  return changed ? { ...doc, compositions } : doc;
}

export interface LayerPatch {
  readonly transform?: Layer['transform'];
  readonly name?: string;
}

/** The minimal set of commands Stage 2 remediation needs. */
export interface DocumentCommands {
  readonly setLayerVisibility: (doc: ProjectDocument, layerId: string, visible: boolean) => ProjectDocument;
  readonly toggleLayerVisibility: (doc: ProjectDocument, layerId: string) => ProjectDocument;
  readonly setLayerLocked: (doc: ProjectDocument, layerId: string, locked: boolean) => ProjectDocument;
  readonly patchLayer: (doc: ProjectDocument, layerId: string, patch: LayerPatch) => ProjectDocument;
}

export function layerById(doc: ProjectDocument, layerId: string): Layer | undefined {
  for (const comp of doc.compositions) {
    const found = comp.layers.find((l) => l.id === layerId);
    if (found) return found;
  }
  return undefined;
}

export const documentCommands: DocumentCommands = {
  setLayerVisibility(doc, layerId, visible) {
    const existing = layerById(doc, layerId);
    if (!existing || existing.visible === visible) return doc;
    return mapLayer(doc, layerId, (l) => ({ ...l, visible }));
  },

  toggleLayerVisibility(doc, layerId) {
    const existing = layerById(doc, layerId);
    if (!existing) return doc;
    return mapLayer(doc, layerId, (l) => ({ ...l, visible: !l.visible }));
  },

  setLayerLocked(doc, layerId, locked) {
    const existing = layerById(doc, layerId);
    if (!existing || existing.locked === locked) return doc;
    return mapLayer(doc, layerId, (l) => ({ ...l, locked }));
  },

  patchLayer(doc, layerId, patch) {
    const existing = layerById(doc, layerId);
    if (!existing) return doc;
    const next: Layer = {
      ...existing,
      ...(patch.name !== undefined ? { name: patch.name } : {}),
      ...(patch.transform !== undefined ? { transform: patch.transform } : {}),
    };
    if (
      next.name === existing.name &&
      next.transform.x === existing.transform.x &&
      next.transform.y === existing.transform.y &&
      next.transform.scaleX === existing.transform.scaleX &&
      next.transform.scaleY === existing.transform.scaleY &&
      next.transform.rotationDeg === existing.transform.rotationDeg &&
      next.transform.opacity === existing.transform.opacity
    ) {
      return doc;
    }
    return mapLayer(doc, layerId, () => next);
  },


};

/**
 * Place an imported image as a layer (Stage 5).
 *
 * Composed from the document factories rather than editing the document literal, so
 * the result is frozen, validated and undoable exactly like every other command. The
 * `assets` manifest is left untouched: importing the bytes is the media store's job,
 * and this command only references what is already there.
 */
export function placeImageLayer(
  project: ProjectDocument,
  options: {
    readonly ids: IdSource;
    /** The composition to place into; the first one when omitted (R3). */
    readonly compositionId?: string;
    readonly assetId: string;
    readonly name: string;
    readonly width: number;
    readonly height: number;
    /** Top-left placement, in composition pixels. */
    readonly x: number;
    readonly y: number;
  },
): ProjectDocument {
  const withLayer = addLayer(project, {
    ids: options.ids,
    ...(options.compositionId === undefined ? {} : { compositionId: options.compositionId }),
    name: options.name,
    kind: 'image',
    transform: { x: options.x, y: options.y, scaleX: 1, scaleY: 1, rotationDeg: 0, opacity: 1 },
  });
  const composition = options.compositionId === undefined
    ? withLayer.compositions[0]
    : withLayer.compositions.find((c) => c.id === options.compositionId);
  const created = composition?.layers.at(-1);
  if (withLayer === project || !composition || !created) return project;

  /**
   * The image geometry is set on the layer the factory just created. A layer with
   * no `assetId` is rejected by validation, so these three fields must be written
   * together — which is why this is one command and not three edits.
   */
  const layers = composition.layers.map((layer) =>
    layer.id === created.id
      ? { ...layer, assetId: options.assetId, imageWidth: options.width, imageHeight: options.height }
      : layer,
  );
  return { ...withLayer, compositions: withLayer.compositions.map((c) => (c === composition ? { ...c, layers } : c)) };
}
