/**
 * A minimal evaluated 3D node (one box, no lights), varied by the box's X position: the fixture
 * for BUG-43's colliding pair under the old 32-bit scene hash.
 */
import type { Scene3DNode } from '@mf/ir';

export function sceneNodeWithX(x: number): Scene3DNode {
  return {
    kind: 'scene3d',
    id: 'L1',
    transform: { m: [1, 0, 0, 0, 1, 0, 0, 0, 1] },
    opacity: 1,
    blend: 'normal',
    masks: [],
    effects: [],
    objects: [{
      id: 'cube',
      primitive: 'box',
      geometry: { width: 1, height: 1, depth: 1, radius: 0.5, length: 1, tube: 0.2, segments: 32, heightSegments: 16, tubularSegments: 48, smooth: 1 },
      material: {
        baseColor: [0.5, 0.5, 0.5, 1], roughness: 0.5, metalness: 0, emissive: [0, 0, 0, 1], emissiveIntensity: 0, opacity: 1,
        baseColorTexture: null, normalTexture: null, roughnessTexture: null, doubleSided: false, depthWrite: true,
      },
      position: [x, 0, 0],
      rotationDeg: [0, 0, 0],
      scale: [1, 1, 1],
      visible: true,
      castShadow: true,
      receiveShadow: true,
      parentId: null,
    }],
    lights: [],
    cameras: [],
    activeCameraId: null,
    ambientColor: [0.03, 0.03, 0.04],
    ambientIntensity: 1,
    background: [0, 0, 0, 1],
    shadowsEnabled: true,
    width: 320,
    height: 180,
    rendered: null,
  } as unknown as Scene3DNode;
}
