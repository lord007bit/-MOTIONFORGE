/**
 * BUG-43: the 3D layer's content hash is part of the preview's frame signature, so two different
 * scenes must not share it. The old 32-bit FNV-1a collided for the pair below (found by a birthday
 * search over box positions); it also stringified texture pixels element by element.
 */
import { describe, expect, it } from 'vitest';
import type { Scene3DNode } from '@mf/ir';
import { hashSceneNode } from '../../apps/motionforge/src/platform/scene3d-runtime.js';
import { sceneNodeWithX } from '../support/scene3d-node.js';

/** The hash the runtime used before the fix, kept here to show the pair really collided. */
function oldFnv32(canonical: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < canonical.length; i += 1) {
    hash ^= canonical.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}
const oldCanonical = (n: Scene3DNode) => JSON.stringify({
  objects: n.objects.map((o) => [o.id, o.primitive, o.geometry, o.material, o.position, o.rotationDeg, o.scale, o.visible, o.castShadow, o.receiveShadow, o.parentId]),
  lights: n.lights, cameras: n.cameras, activeCameraId: n.activeCameraId, ambientColor: n.ambientColor, ambientIntensity: n.ambientIntensity,
  background: n.background, shadowsEnabled: n.shadowsEnabled, depthPlane: n.depthPlane, width: n.width, height: n.height,
});

const withTexture = (n: Scene3DNode, assetId: string, size: number): Scene3DNode => ({
  ...n,
  objects: n.objects.map((o) => ({
    ...o,
    material: { ...o.material, baseColorTexture: { assetId, width: size, height: size, pixels: new Uint8Array(size * size * 4), srgb: true } },
  })),
});

describe('BUG-43: the scene hash', () => {
  it('separates two scenes the old 32-bit hash could not', () => {
    const a = sceneNodeWithX(7.509);
    const b = sceneNodeWithX(72.42);
    expect(oldFnv32(oldCanonical(a))).toBe(oldFnv32(oldCanonical(b)));
    expect(hashSceneNode(a)).not.toBe(hashSceneNode(b));
    expect(hashSceneNode(a)).toMatch(/^s3d:[0-9a-f]{16}$/);
  });

  it('is stable, and changes with any pixel-affecting field', () => {
    const a = sceneNodeWithX(1);
    expect(hashSceneNode(sceneNodeWithX(1))).toBe(hashSceneNode(a));
    expect(hashSceneNode({ ...a, width: 321 })).not.toBe(hashSceneNode(a));
    expect(hashSceneNode({ ...a, ambientIntensity: 2 })).not.toBe(hashSceneNode(a));
  });

  it('signs a texture by asset and size, without walking its pixels', () => {
    const base = sceneNodeWithX(0);
    const big = withTexture(base, 'img-1', 2048);
    expect(hashSceneNode(big)).not.toBe(hashSceneNode(base));
    expect(hashSceneNode(withTexture(base, 'img-2', 2048))).not.toBe(hashSceneNode(big));
    const t0 = performance.now();
    hashSceneNode(big);
    // Stringifying 16 M pixel bytes took seconds; the asset id takes microseconds.
    expect(performance.now() - t0).toBeLessThan(50);
  });
});

describe('a model\'s clip and time are part of the picture (R8.8, BUG-60)', () => {
  it('two times, two clips, or a clip against none, hash differently; the same pose hashes the same', () => {
    const base = sceneNodeWithX(0);
    const model = { assetId: 'asset-rig', meshes: [], boundsMin: [0, 0, 0], boundsMax: [1, 1, 1], triangles: 0 } as const;
    const posed = (animation?: { clip: number; time: number }): Scene3DNode => ({
      ...base,
      objects: [{ ...base.objects[0]!, primitive: 'model', geometry: {}, model, ...(animation ? { animation } : {}) }],
    });
    const hashes = [posed(), posed({ clip: 0, time: 0.5 }), posed({ clip: 0, time: 1 }), posed({ clip: 1, time: 0.5 })].map(hashSceneNode);
    expect(new Set(hashes).size).toBe(4);
    expect(hashSceneNode(posed({ clip: 0, time: 0.5 }))).toBe(hashes[1]);
  });
});
