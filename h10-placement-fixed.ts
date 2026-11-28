import type { Composition } from '@mf/doc';
import type { SceneNode, Scene3DNode } from '@mf/ir';

/** Root-only placement. Invalid requests are omitted with reasons, never rendered as flat overlays. */
export function placeDepthLayers(composition: Composition, nodes: readonly SceneNode[], skipped: { layerId: string; reason: string }[]): SceneNode[] {
  const placements = composition.layers.filter(l => l.depthPlacement);
  if (!placements.length) return [...nodes];
  const byId = new Map(nodes.map(n => [n.id, n]));
  const inserts = new Map<string, { node: SceneNode; distance: number }>();
  const consumed = new Set(placements.map(l => l.id as string));
  for (const layer of placements) {
    const p = layer.depthPlacement!;
    const source = byId.get(layer.id);
    const target = byId.get(p.targetSceneLayerId);
    const fail = (reason: string) => skipped.push({ layerId: layer.id, reason: `Depth placement: ${reason}` });
    if (!layer.visible) continue;
    if (!source || layer.parentId || !['shape','solid','image','text','particle'].includes(layer.kind)) { fail('only ungrouped drawable 2D layers are supported'); continue; }
    if (!target || target.kind !== 'scene3d') { fail('target must be a visible, ungrouped 3D scene in this composition'); continue; }
    if (!Number.isFinite(p.cameraDistance) || p.cameraDistance <= 0) { fail('camera distance must be finite and positive'); continue; }
    if (placements.filter(l => l.depthPlacement?.targetSceneLayerId === target.id && l.visible).length !== 1) { fail('only one inserted layer per scene is supported'); continue; }
    if (target.opacity !== 1 || target.blend !== 'normal' || target.masks.length || target.effects.length ||
        target.transform.m.some((v, i) => v !== [1,0,0,0,1,0,0,0,1][i]) || target.shadowsEnabled ||
        target.objects.some(o => o.material.opacity !== 1 || !o.material.depthWrite)) {
      fail('requires an untransformed opaque scene with normal blend, full opacity, no effects/masks or shadows'); continue;
    }
    inserts.set(target.id, { node: source, distance: p.cameraDistance });
  }
  const output: SceneNode[] = [];
  for (const node of nodes) {
    if (consumed.has(node.id)) continue;
    const insertion = inserts.get(node.id);
    if (!insertion || node.kind !== 'scene3d') { output.push(node); continue; }
    const scene: Scene3DNode = { ...node, depthPlane: insertion.distance };
    const partition = node.rendered?.partition;
    if (!partition || partition.distance !== insertion.distance) {
      output.push({ ...scene, rendered: null });
      skipped.push({ layerId: insertion.node.id, reason: 'Depth placement: waiting for matching 3D partitions (WebGPU required)' });
      continue;
    }
    // Root painter order preserves the inserted layer's existing mask/effect/blend pipeline.
    output.push(scene, insertion.node, { ...scene, id: `${scene.id}:depth-near`, rendered: {
      width: node.rendered!.width, height: node.rendered!.height,
      pixels: partition.nearPixels, contentHash: `${node.rendered!.contentHash}:near`,
    } });
  }
  // Reject nested sources too: never leave a misplaced child silently drawing in its old slot.
  const stripNested = (node: SceneNode): SceneNode => 'children' in node ? { ...node, children: node.children.filter(n => !consumed.has(n.id)).map(stripNested) } : node;
  return output.map(stripNested);
}
