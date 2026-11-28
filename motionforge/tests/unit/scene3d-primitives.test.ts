/**
 * Primitives, materials and cameras — the parts of the 3D model an author actually touches.
 *
 * These run without a GPU because everything here is geometry data and material values. What a
 * GPU test adds on top is whether the picture is right; this suite is about whether the numbers
 * handed to the GPU are the ones the author asked for.
 */
import { describe, expect, it } from 'vitest';
import { DirectionalLight, Mesh, OrthographicCamera, PerspectiveCamera, PointLight, SpotLight } from 'three';
import { buildGeometry, buildOrUpdate, createSceneCache, estimateTriangles, type GeometrySpec } from '@mf/scene3d';
import type { Scene3DCameraIr, Scene3DLightIr, Scene3DNode, Scene3DObjectIr } from '@mf/ir';
import { IDENTITY_MAT3 } from '@mf/ir';

const spec = (overrides: Partial<GeometrySpec> = {}): GeometrySpec => ({
  width: 1,
  height: 1,
  depth: 1,
  radius: 0.5,
  length: 1,
  tube: 0.2,
  segments: 24,
  heightSegments: 12,
  tubularSegments: 32,
  smooth: 1,
  ...overrides,
});

describe('primitives', () => {
  it.each(['box', 'sphere', 'plane', 'cylinder', 'cone', 'torus', 'capsule'] as const)(
    'builds a %s with vertices and normals',
    (primitive) => {
      const geometry = buildGeometry(primitive, spec());
      const position = geometry.getAttribute('position');
      expect(position).toBeDefined();
      expect(position.count).toBeGreaterThan(0);
      expect(geometry.getAttribute('normal')).toBeDefined();
      geometry.dispose();
    },
  );

  it('centres every primitive on its own origin', () => {
    /**
     * The pivot convention, asserted rather than described. A box of width 2 centred on zero
     * spans -1..1; if a change ever shifts that, rotation starts swinging objects around a
     * distant point and every authored transform silently means something else.
     */
    for (const primitive of ['box', 'sphere', 'plane', 'cylinder', 'cone', 'torus', 'capsule'] as const) {
      const geometry = buildGeometry(primitive, spec({ width: 2, height: 2, depth: 2, radius: 1, length: 2, tube: 0.25 }));
      geometry.computeBoundingBox();
      const box = geometry.boundingBox;
      expect(box).not.toBeNull();
      if (box) {
        const centre = [(box.min.x + box.max.x) / 2, (box.min.y + box.max.y) / 2, (box.min.z + box.max.z) / 2];
        // A torus is thick in Z by construction, but still centred.
        for (const axis of centre) expect(Math.abs(axis)).toBeLessThan(1e-6);
      }
      geometry.dispose();
    }
  });

  it('honours the requested dimensions', () => {
    const geometry = buildGeometry('box', spec({ width: 3, height: 2, depth: 1 }));
    geometry.computeBoundingBox();
    expect(geometry.boundingBox?.max.x).toBeCloseTo(1.5, 6);
    expect(geometry.boundingBox?.max.y).toBeCloseTo(1, 6);
    expect(geometry.boundingBox?.max.z).toBeCloseTo(0.5, 6);
    geometry.dispose();
  });

  it('gives a plane zero thickness', () => {
    const geometry = buildGeometry('plane', spec({ width: 2, height: 2 }));
    geometry.computeBoundingBox();
    expect(geometry.boundingBox?.max.z).toBeCloseTo(0, 6);
    geometry.dispose();
  });

  it('clamps a degenerate segment count instead of building nothing', () => {
    /**
     * `segments: 0` reaching `SphereGeometry` produces an empty geometry — an object that exists,
     * casts a shadow in the hierarchy, and renders nothing. Clamping makes the failure visible as
     * a coarse sphere rather than as an invisible object.
     */
    const geometry = buildGeometry('sphere', spec({ segments: 0 }));
    expect(geometry.getAttribute('position').count).toBeGreaterThan(0);
    geometry.dispose();
  });

  it('produces flat normals when smooth is off, and more vertices', () => {
    const smooth = buildGeometry('box', spec({ smooth: 1 }));
    const flat = buildGeometry('box', spec({ smooth: 0 }));
    // Flat shading requires unshared vertices: a box's 24 corners become 36 vertices.
    expect(flat.getAttribute('position').count).toBeGreaterThanOrEqual(smooth.getAttribute('position').count);
    expect(flat.index).toBeNull();
    smooth.dispose();
    flat.dispose();
  });

  it('estimates triangles in the right ballpark', () => {
    const estimate = estimateTriangles('sphere', spec({ segments: 24, heightSegments: 12 }));
    const actual = buildGeometry('sphere', spec({ segments: 24, heightSegments: 12 })).index!.count / 3;
    // Within a segment's worth of error; the estimate exists to avoid building the geometry.
    expect(Math.abs(estimate - actual)).toBeLessThan(100);
  });
});

describe('cameras', () => {
  const cameraIr = (overrides: Partial<Scene3DCameraIr> = {}): Scene3DCameraIr => ({
    id: 'cam',
    kind: 'perspective',
    fovDeg: 45,
    orthoHeight: 10,
    near: 0.1,
    far: 1000,
    position: [0, 0, 5],
    rotationDeg: [0, 0, 0],
    target: [0, 0, 0],
    ...overrides,
  });

  const sceneWith = (cameras: Scene3DCameraIr[], activeCameraId: string | null): Scene3DNode =>
    ({
      kind: 'scene3d',
      id: 'l',
      transform: IDENTITY_MAT3,
      opacity: 1,
      blend: 'normal',
      masks: [],
      effects: [],
      objects: [],
      lights: [],
      cameras,
      activeCameraId,
      ambientColor: [1, 1, 1],
      ambientIntensity: 0.2,
      background: [0, 0, 0, 0],
      shadowsEnabled: false,
      width: 800,
      height: 400,
      rendered: null,
    }) as Scene3DNode;

  it('uses the active camera', () => {
    const cache = createSceneCache();
    const handle = buildOrUpdate(
      sceneWith([cameraIr({ id: 'a', fovDeg: 30 }), cameraIr({ id: 'b', fovDeg: 60 })], 'b'),
      cache,
      null,
    );
    expect(handle.camera).toBeInstanceOf(PerspectiveCamera);
    expect((handle.camera as PerspectiveCamera).fov).toBe(60);
  });

  it('derives aspect from the scene size', () => {
    const cache = createSceneCache();
    const handle = buildOrUpdate(sceneWith([cameraIr()], 'cam'), cache, null);
    expect((handle.camera as PerspectiveCamera).aspect).toBeCloseTo(2, 6);
  });

  it('builds an orthographic camera with the right frustum', () => {
    const cache = createSceneCache();
    const handle = buildOrUpdate(
      sceneWith([cameraIr({ kind: 'orthographic', orthoHeight: 10 })], 'cam'),
      cache,
      null,
    );
    const camera = handle.camera as OrthographicCamera;
    expect(camera).toBeInstanceOf(OrthographicCamera);
    // Height 10 with aspect 2 → width 20 → half-extents 10 and 5.
    expect(camera.right - camera.left).toBeCloseTo(20, 6);
    expect(camera.top - camera.bottom).toBeCloseTo(10, 6);
  });

  it('supplies a default view camera when the scene has none', () => {
    /**
     * A scene with objects and no camera must still render. Refusing would make "add a 3D layer,
     * see nothing" the first experience of the feature.
     */
    const cache = createSceneCache();
    const handle = buildOrUpdate(sceneWith([], null), cache, null);
    expect(handle.camera).toBeInstanceOf(PerspectiveCamera);
    expect(handle.camera.position.z).toBeGreaterThan(0);
  });

  it('does not apply a target rotation when the camera has its own rotation', () => {
    const cache = createSceneCache();
    const handle = buildOrUpdate(
      sceneWith([cameraIr({ rotationDeg: [0, 90, 0], target: [100, 100, 100] })], 'cam'),
      cache,
      null,
    );
    // Authored rotation wins; the stale target must not swing the camera.
    expect(handle.camera.rotation.y).toBeCloseTo(Math.PI / 2, 6);
  });
});

describe('lights', () => {
  const lightIr = (overrides: Partial<Scene3DLightIr> = {}): Scene3DLightIr => ({
    id: 'key',
    kind: 'directional',
    color: [1, 1, 1],
    intensity: 2,
    coneAngleDeg: 30,
    penumbra: 0,
    range: 0,
    position: [1, 2, 3],
    rotationDeg: [0, 0, 0],
    castShadow: false,
    shadowMapSize: 1024,
    shadowBias: -0.0001,
    shadowNormalBias: 0.02,
    visible: true,
    ...overrides,
  });

  const sceneWithLights = (lights: Scene3DLightIr[]): Scene3DNode =>
    ({
      kind: 'scene3d',
      id: 'l',
      transform: IDENTITY_MAT3,
      opacity: 1,
      blend: 'normal',
      masks: [],
      effects: [],
      objects: [],
      lights,
      cameras: [],
      activeCameraId: null,
      ambientColor: [0.5, 0.5, 0.5],
      ambientIntensity: 0.3,
      background: [0, 0, 0, 0],
      shadowsEnabled: false,
      width: 100,
      height: 100,
      rendered: null,
    }) as Scene3DNode;

  it('creates the right light type for each kind', () => {
    const cache = createSceneCache();
    const handle = buildOrUpdate(
      sceneWithLights([
        lightIr({ id: 'd', kind: 'directional' }),
        lightIr({ id: 'p', kind: 'point' }),
        lightIr({ id: 's', kind: 'spot' }),
      ]),
      cache,
      null,
    );
    expect(handle.scene.getObjectByName('light:d')).toBeInstanceOf(DirectionalLight);
    expect(handle.scene.getObjectByName('light:p')).toBeInstanceOf(PointLight);
    expect(handle.scene.getObjectByName('light:s')).toBeInstanceOf(SpotLight);
  });

  it('reuses the same light object across frames', () => {
    const cache = createSceneCache();
    const first = buildOrUpdate(sceneWithLights([lightIr()]), cache, null);
    const second = buildOrUpdate(sceneWithLights([lightIr({ intensity: 5 })]), cache, first);
    expect(second.scene.getObjectByName('light:key')).toBe(first.scene.getObjectByName('light:key'));
    expect((second.scene.getObjectByName('light:key') as DirectionalLight).intensity).toBe(5);
  });

  it('removes a light that is gone', () => {
    const cache = createSceneCache();
    const first = buildOrUpdate(sceneWithLights([lightIr()]), cache, null);
    const second = buildOrUpdate(sceneWithLights([]), cache, first);
    expect(second.scene.getObjectByName('light:key')).toBeUndefined();
  });

  it('applies shadow settings only where a light supports them', () => {
    const cache = createSceneCache();
    const handle = buildOrUpdate(
      sceneWithLights([lightIr({ castShadow: true, shadowMapSize: 2048 })]),
      cache,
      null,
    );
    const light = handle.scene.getObjectByName('light:key') as DirectionalLight;
    expect(light.castShadow).toBe(true);
    expect(light.shadow.mapSize.width).toBe(2048);
  });
});

describe('object flags', () => {
  it('carries cast/receive shadow and visibility onto the mesh', () => {
    const cache = createSceneCache();
    const objectIr: Scene3DObjectIr = {
      id: 'a',
      primitive: 'box',
      geometry: { width: 1, height: 1, depth: 1, segments: 1, heightSegments: 1 },
      material: {
        baseColor: [0.5, 0.5, 0.5, 1],
        roughness: 0.5,
        metalness: 0,
        emissive: [0, 0, 0, 1],
        emissiveIntensity: 0,
        opacity: 1,
        baseColorTexture: null,
        normalTexture: null,
        roughnessTexture: null,
        doubleSided: false,
        depthWrite: true,
      },
      position: [0, 0, 0],
      rotationDeg: [0, 0, 0],
      scale: [1, 1, 1],
      visible: false,
      castShadow: true,
      receiveShadow: true,
      parentId: null,
    };
    const handle = buildOrUpdate(
      {
        kind: 'scene3d',
        id: 'l',
        transform: IDENTITY_MAT3,
        opacity: 1,
        blend: 'normal',
        masks: [],
        effects: [],
        objects: [objectIr],
        lights: [],
        cameras: [],
        activeCameraId: null,
        ambientColor: [1, 1, 1],
        ambientIntensity: 0.2,
        background: [0, 0, 0, 0],
        shadowsEnabled: false,
        width: 100,
        height: 100,
        rendered: null,
      } as Scene3DNode,
      cache,
      null,
    );
    const mesh = handle.objects.get('a') as Mesh;
    expect(mesh.visible).toBe(false);
    expect(mesh.castShadow).toBe(true);
    expect(mesh.receiveShadow).toBe(true);
  });
});
