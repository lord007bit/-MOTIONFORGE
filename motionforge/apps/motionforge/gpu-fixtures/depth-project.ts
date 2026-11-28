import { sequentialIdSource } from '@mf/core';
import { addLayer, createProject, DEFAULT_MATERIAL, DEFAULT_GEOMETRY, DEFAULT_CAMERA, type SceneObject, type ProjectDocument, type BlendMode } from '@mf/doc';
/** Analytic authored project used by both unit and GPU acceptance tests. */
export function depthProject(distance = 5, alpha = 1, blend: BlendMode = 'normal'): ProjectDocument {
  const ids = sequentialIdSource(100);
  let doc = createProject({ width: 64, height: 64, durationFrames: 60 });
  doc = addLayer(doc, { ids, kind: 'scene3d', name: 'Depth scene' });
  doc = addLayer(doc, { ids, kind: 'shape', name: 'Inserted green' });
  const comp = doc.compositions[0]!;
  const [sceneLayer, planeLayer] = comp.layers.slice(-2);
  if (!sceneLayer || !planeLayer) throw new Error('fixture layers missing');
  const object = (id: string, size: number, z: number, emissive: readonly [number, number, number]): SceneObject => ({
    id, name: id, primitive: 'plane', geometry: { ...DEFAULT_GEOMETRY, width: size, height: size },
    material: { ...DEFAULT_MATERIAL, baseColor: [0,0,0,1], emissive: [...emissive, 1], emissiveIntensity: 1 },
    transform: { position: [0,0,z], rotationDeg: [0,0,0], scale: [1,1,1] }, parentId: null, visible: true, castShadow: false, receiveShadow: false,
  });
  const transform = { x: 0, y: 0, scaleX: 1, scaleY: 1, rotationDeg: 0, opacity: 1 };
  return { ...doc, compositions: [{ ...comp, settings: { ...comp.settings, background: { r: 0, g: 0, b: 0, a: 1 } }, layers: [
    { ...sceneLayer, transform, scene: { objects: [object('near', 4, -2, [1,0,0]), object('far', 8, -8, [0,0,1])], lights: [],
      cameras: [{ id: 'camera', name: 'Camera', transform: { position: [0,0,0], rotationDeg: [0,0,0], scale: [1,1,1] }, camera: { ...DEFAULT_CAMERA, kind: 'orthographic', orthoHeight: 8, target: [0,0,-1], near: 0.1, far: 20 } }],
      activeCameraId: 'camera', ambientColor: [0,0,0], ambientIntensity: 0, background: [0,0,0,0], shadowsEnabled: false } },
    { ...planeLayer, transform, fill: { r: 0, g: 1, b: 0, a: alpha }, shape: { kind: 'rect', x: 0, y: 0, width: 64, height: 64, cornerRadius: 0 }, blend,
      depthPlacement: { targetSceneLayerId: sceneLayer.id, cameraDistance: distance } },
  ] }] };
}
