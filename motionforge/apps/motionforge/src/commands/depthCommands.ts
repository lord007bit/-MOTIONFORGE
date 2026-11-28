import type { DepthPlacement, ProjectDocument } from '@mf/doc';
/** Canonical document edit; normal history provides undo/redo and persistence. */
export function setDepthPlacement(doc: ProjectDocument, layerId: string, placement: DepthPlacement | null): ProjectDocument {
  let changed = false;
  const compositions = doc.compositions.map(comp => {
    const source = comp.layers.find(l => l.id === layerId);
    if (!source || source.locked) return comp;
    if (placement && (!['shape','solid','image','text','particle'].includes(source.kind) || source.parentId ||
      !Number.isFinite(placement.cameraDistance) || placement.cameraDistance <= 0 ||
      !comp.layers.some(l => l.id === placement.targetSceneLayerId && l.kind === 'scene3d' && !l.parentId) ||
      comp.layers.some(l => l.id !== layerId && l.depthPlacement?.targetSceneLayerId === placement.targetSceneLayerId))) return comp;
    if ((!placement && !source.depthPlacement) || (placement && source.depthPlacement?.targetSceneLayerId === placement.targetSceneLayerId && source.depthPlacement.cameraDistance === placement.cameraDistance)) return comp;
    changed = true;
    return { ...comp, layers: comp.layers.map(layer => {
      if (layer.id !== layerId) return layer;
      const { depthPlacement: _old, ...rest } = layer;
      return placement ? { ...rest, depthPlacement: placement } : rest;
    }) };
  });
  return changed ? { ...doc, compositions } : doc;
}
