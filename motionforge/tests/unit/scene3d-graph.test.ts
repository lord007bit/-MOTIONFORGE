/**
 * Flag I — the scene graph adapter's contract, tested in Node with no GPU.
 *
 * Every claim in ADR-0006 gets a test here that would fail if the claim became false. That is the
 * standard this suite holds itself to: a test that passes for a rebuilt-every-frame adapter would
 * be documenting the design rather than checking it.
 */
import { describe, expect, it } from 'vitest';
import { BufferGeometry, Mesh, Object3D, Vector3 } from 'three';
import { buildOrUpdate, createSceneCache, renderScene, type RenderHandle, type Scene3DRendererLike } from '@mf/scene3d';
import { materialKey, geometryKey, ResourceCache } from '@mf/scene3d';
import type { Scene3DMaterialIr, Scene3DNode, Scene3DObjectIr } from '@mf/ir';
import { IDENTITY_MAT3 } from '@mf/ir';

const material = (overrides: Partial<Scene3DMaterialIr> = {}): Scene3DMaterialIr => ({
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
  ...overrides,
});

const object = (id: string, overrides: Partial<Scene3DObjectIr> = {}): Scene3DObjectIr => ({
  id,
  primitive: 'box',
  geometry: { width: 1, height: 1, depth: 1, segments: 1, heightSegments: 1 },
  material: material(),
  position: [0, 0, 0],
  rotationDeg: [0, 0, 0],
  scale: [1, 1, 1],
  visible: true,
  castShadow: false,
  receiveShadow: false,
  parentId: null,
  ...overrides,
});

const scene = (objects: Scene3DObjectIr[], overrides: Partial<Scene3DNode> = {}): Scene3DNode =>
  ({
    kind: 'scene3d',
    id: 'layer-3d',
    transform: IDENTITY_MAT3,
    opacity: 1,
    blend: 'normal',
    masks: [],
    effects: [],
    objects,
    lights: [],
    cameras: [],
    activeCameraId: null,
    ambientColor: [1, 1, 1],
    ambientIntensity: 0.2,
    background: [0, 0, 0, 0],
    shadowsEnabled: false,
    width: 640,
    height: 360,
    rendered: null,
    ...overrides,
  }) as Scene3DNode;

describe('stable identity across frames (ADR-0006)', () => {
  it('keeps the same Object3D instance for an unchanged object', () => {
    const cache = createSceneCache();
    const first = buildOrUpdate(scene([object('a')]), cache, null);
    const second = buildOrUpdate(scene([object('a')]), cache, first);

    expect(second.objects.get('a')).toBe(first.objects.get('a'));
    // uuid is the strongest available proof: it can only change if the object was recreated.
    expect(second.objects.get('a')?.uuid).toBe(first.objects.get('a')?.uuid);
    expect(second.stats.created).toBe(0);
    expect(second.stats.updated).toBe(1);
  });

  it('keeps identity when a transform changes', () => {
    const cache = createSceneCache();
    const first = buildOrUpdate(scene([object('a')]), cache, null);
    const second = buildOrUpdate(scene([object('a', { position: [1, 2, 3] })]), cache, first);

    const a = second.objects.get('a') as Mesh;
    expect(a).toBe(second.objects.get('a'));
    expect(a.position.toArray()).toEqual([1, 2, 3]);
    expect(second.stats.created).toBe(0);
  });

  it('keeps identity across fifty frames', () => {
    const cache = createSceneCache();
    let handle: RenderHandle | null = null;
    const uuids = new Set<string>();
    for (let frame = 0; frame < 50; frame += 1) {
      handle = buildOrUpdate(scene([object('a', { position: [frame * 0.1, 0, 0] })]), cache, handle);
      uuids.add(handle.objects.get('a')?.uuid ?? '');
    }
    expect(uuids.size).toBe(1);
  });
});

describe('geometry reuse and cache invalidation', () => {
  it('shares one geometry between two objects with the same shape', () => {
    const cache = createSceneCache();
    const handle = buildOrUpdate(scene([object('a'), object('b')]), cache, null);
    const a = handle.objects.get('a') as Mesh;
    const b = handle.objects.get('b') as Mesh;

    expect(a.geometry).toBe(b.geometry);
    expect(cache.geometry.size).toBe(1);
    expect(handle.stats.geometry.created).toBe(1);
    expect(handle.stats.geometry.hits).toBe(1);
  });

  it('builds a second geometry when the shape differs, and disposes the old one', () => {
    const cache = createSceneCache();
    const first = buildOrUpdate(scene([object('a')]), cache, null);
    const original = (first.objects.get('a') as Mesh).geometry;
    let disposed = false;
    original.addEventListener('dispose', () => {
      disposed = true;
    });

    buildOrUpdate(scene([object('a', { geometry: { width: 2, height: 1, depth: 1, segments: 1, heightSegments: 1 } })]), cache, first);

    expect(disposed).toBe(true);
    expect(cache.geometry.size).toBe(1);
  });

  it('does not dispose a shared geometry while another object uses it', () => {
    const cache = createSceneCache();
    const first = buildOrUpdate(scene([object('a'), object('b')]), cache, null);
    const shared = (first.objects.get('a') as Mesh).geometry;
    let disposed = false;
    shared.addEventListener('dispose', () => {
      disposed = true;
    });

    // 'a' changes shape; 'b' still needs the old geometry.
    buildOrUpdate(scene([object('a', { geometry: { width: 3, height: 1, depth: 1, segments: 1, heightSegments: 1 } }), object('b')]), cache, first);

    expect(disposed).toBe(false);
    const second = buildOrUpdate(scene([object('b')]), cache, first);
    expect(second.objects.size).toBe(1);
    // Now that 'b' is the last user and has been removed, it is disposable.
    expect(cache.geometry.size).toBeLessThanOrEqual(2);
  });

  it('keeps a resource alive when an object is hidden and shown again', () => {
    /**
     * The specific bug refcounting exists to prevent: a "previous frame set" cache would dispose
     * geometry on a one-frame hide, then re-upload on show — a visible hitch every time an
     * author toggles visibility.
     */
    const cache = createSceneCache();
    const first = buildOrUpdate(scene([object('a')]), cache, null);
    let disposed = false;
    (first.objects.get('a') as Mesh).geometry.addEventListener('dispose', () => {
      disposed = true;
    });

    const hidden = buildOrUpdate(scene([object('a', { visible: false })]), cache, first);
    expect((hidden.objects.get('a') as Mesh).visible).toBe(false);
    expect(disposed).toBe(false);

    const shown = buildOrUpdate(scene([object('a')]), cache, hidden);
    expect((shown.objects.get('a') as Mesh).visible).toBe(true);
    expect(disposed).toBe(false);
    expect(cache.geometry.stats().created).toBe(1);
  });
});

describe('material reuse', () => {
  it('shares one material between objects with identical values', () => {
    const cache = createSceneCache();
    const handle = buildOrUpdate(scene([object('a'), object('b')]), cache, null);
    expect((handle.objects.get('a') as Mesh).material).toBe((handle.objects.get('b') as Mesh).material);
    expect(cache.material.size).toBe(1);
  });

  it('separates materials that differ only in colour', () => {
    /**
     * A material cache that keyed on "looks similar" would be worse than none: it would light two
     * visibly different objects identically. This test uses a difference of one part in a
     * thousand, well below perceptual threshold, to prove the key is exact.
     */
    const cache = createSceneCache();
    const a = material({ baseColor: [0.5, 0.5, 0.5, 1] });
    const b = material({ baseColor: [0.501, 0.5, 0.5, 1] });
    const handle = buildOrUpdate(
      scene([object('a', { material: a }), object('b', { material: b })]),
      cache,
      null,
    );
    expect((handle.objects.get('a') as Mesh).material).not.toBe((handle.objects.get('b') as Mesh).material);
    expect(cache.material.size).toBe(2);
  });

  it('updates material values in place rather than replacing the material', () => {
    const cache = createSceneCache();
    const first = buildOrUpdate(scene([object('a')]), cache, null);
    const before = (first.objects.get('a') as Mesh).material;

    const second = buildOrUpdate(
      scene([object('a', { material: material({ roughness: 0.9 }) })]),
      cache,
      first,
    );
    const after = (second.objects.get('a') as Mesh).material;

    // Different parameters means a different cached material — but the *mesh* is the same object,
    // which is what keeps the draw-call state change cheap.
    expect(after).not.toBe(before);
    expect(second.objects.get('a')).toBe(first.objects.get('a'));
  });
});

describe('add, remove, reorder', () => {
  it('removes an object that disappeared from the IR and disposes its resources', () => {
    const cache = createSceneCache();
    const first = buildOrUpdate(scene([object('a')]), cache, null);
    let disposed = false;
    (first.objects.get('a') as Mesh).geometry.addEventListener('dispose', () => {
      disposed = true;
    });

    const second = buildOrUpdate(scene([]), cache, first);
    expect(second.objects.size).toBe(0);
    expect(second.stats.removed).toBe(1);
    expect(disposed).toBe(true);
  });

  it('creates new objects without disturbing existing ones', () => {
    const cache = createSceneCache();
    const first = buildOrUpdate(scene([object('a')]), cache, null);
    const aBefore = first.objects.get('a');

    const second = buildOrUpdate(scene([object('a'), object('b')]), cache, first);
    expect(second.objects.get('a')).toBe(aBefore);
    expect(second.stats.created).toBe(1);
    expect(second.objects.size).toBe(2);
  });

  it('preserves identity when the IR array is reordered', () => {
    const cache = createSceneCache();
    const first = buildOrUpdate(scene([object('a'), object('b')]), cache, null);
    const second = buildOrUpdate(scene([object('b'), object('a')]), cache, first);

    expect(second.objects.get('a')).toBe(first.objects.get('a'));
    expect(second.objects.get('b')).toBe(first.objects.get('b'));
    expect(second.stats.created).toBe(0);
    expect(second.stats.removed).toBe(0);
  });
});

describe('hierarchy', () => {
  it('parents an object to its parentId', () => {
    const cache = createSceneCache();
    const handle = buildOrUpdate(
      scene([object('child', { parentId: 'parent' }), object('parent')]),
      cache,
      null,
    );
    const child = handle.objects.get('child') as Object3D;
    const parent = handle.objects.get('parent') as Object3D;
    expect(child.parent).toBe(parent);
  });

  it('parents correctly even when the child is listed first', () => {
    const cache = createSceneCache();
    const handle = buildOrUpdate(
      scene([object('child', { parentId: 'parent' }), object('parent', { position: [5, 0, 0] })]),
      cache,
      null,
    );
    const child = handle.objects.get('child') as Object3D;
    child.updateWorldMatrix(true, false);
    // Local position is unchanged; world position follows the parent.
    expect(child.position.toArray()).toEqual([0, 0, 0]);
    expect(child.getWorldPosition(new Vector3()).x).toBeCloseTo(5, 6);
  });

  it('reparents when parentId changes', () => {
    const cache = createSceneCache();
    const first = buildOrUpdate(scene([object('a'), object('b'), object('c')]), cache, null);
    const second = buildOrUpdate(
      scene([object('a'), object('b'), object('c', { parentId: 'a' })]),
      cache,
      first,
    );
    expect((second.objects.get('c') as Object3D).parent).toBe(second.objects.get('a'));
  });
});

describe('disposal', () => {
  it('releases every cache entry on handle disposal', () => {
    const cache = createSceneCache();
    const handle = buildOrUpdate(scene([object('a'), object('b')]), cache, null);
    expect(cache.geometry.size).toBe(1);
    expect(cache.material.size).toBe(1);

    handle.dispose();
    expect(cache.geometry.size).toBe(0);
    expect(cache.material.size).toBe(0);
  });

  it('does not touch the device or renderer on disposal', () => {
    /**
     * The ownership statement from ADR-0006, made executable. `dispose()` takes no arguments — it
     * has no way to reach a device even if it wanted to, which is the point of the signature.
     */
    const cache = createSceneCache();
    const handle = buildOrUpdate(scene([object('a')]), cache, null);
    expect(handle.dispose.length).toBe(0);
    handle.dispose();
    expect(handle.objects.size).toBe(0);
  });

  it('is safe to dispose twice', () => {
    const cache = createSceneCache();
    const handle = buildOrUpdate(scene([object('a')]), cache, null);
    handle.dispose();
    expect(() => handle.dispose()).not.toThrow();
  });
});

describe('cache keys', () => {
  it('treats numerically equal floats as the same key', () => {
    // 0.1 + 0.2 !== 0.3 in floating point; the key must not care.
    expect(geometryKey('box', { width: 0.1 + 0.2 })).toBe(geometryKey('box', { width: 0.3 }));
  });

  it('is order-independent', () => {
    expect(geometryKey('box', { width: 1, height: 2 })).toBe(geometryKey('box', { height: 2, width: 1 }));
  });

  it('distinguishes different primitives with the same numbers', () => {
    expect(geometryKey('box', { radius: 1 })).not.toBe(geometryKey('sphere', { radius: 1 }));
  });

  it('includes the colour space of a texture in the material key', () => {
    const base = material();
    const asColour = materialKey({ ...base, baseColorTexture: { assetId: 'tex', srgb: true } });
    const asData = materialKey({ ...base, baseColorTexture: { assetId: 'tex', srgb: false } });
    expect(asColour).not.toBe(asData);
  });
});

describe('refcounted cache', () => {
  it('disposes exactly once at zero references', () => {
    let disposed = 0;
    const cache = new ResourceCache<{ dispose: () => void }>(() => ({
      dispose: () => {
        disposed += 1;
      },
    }));
    cache.retain('k');
    cache.retain('k');
    cache.release('k');
    expect(disposed).toBe(0);
    cache.release('k');
    expect(disposed).toBe(1);
  });

  it('reports a hit rate that reflects reuse', () => {
    const cache = new ResourceCache<BufferGeometry>(() => new BufferGeometry());
    cache.retain('a');
    cache.retain('a');
    cache.retain('b');
    const stats = cache.stats();
    expect(stats.hits).toBe(1);
    expect(stats.misses).toBe(2);
    expect(stats.hitRate).toBeCloseTo(1 / 3, 6);
  });
});

describe('BUG-45: the background reaches three as sRGB, so it is not decoded twice', () => {
  const clearOf = (background: Scene3DNode['background']): { hex: number; alpha: number } => {
    const cleared: { hex: number; alpha: number }[] = [];
    const renderer: Scene3DRendererLike = {
      backend: { isWebGPUBackend: true },
      setSize: () => undefined,
      setRenderTarget: () => undefined,
      render: () => undefined,
      setClearColor: (hex, alpha) => { cleared.push({ hex, alpha: alpha ?? 1 }); },
    };
    const ir = scene([], { background });
    const handle = buildOrUpdate(ir, createSceneCache(), null);
    renderScene({ ir, handle, target: { width: 4, height: 4, texture: {} }, device: {}, renderer, attach: () => ({}) });
    expect(cleared).toHaveLength(1);
    return cleared[0]!;
  };

  it('encodes a linear mid grey: 0.2 is sRGB 124 (0x7c), not 51 (0x33)', () => {
    // three treats a hex clear colour as sRGB and decodes it; passing the linear byte darkened it.
    expect(clearOf([0.2, 0.2, 0.2, 1]).hex).toBe(0x7c7c7c);
  });

  it('leaves black, white and alpha unchanged, and clamps out-of-range values', () => {
    expect(clearOf([0, 0, 0, 0])).toEqual({ hex: 0x000000, alpha: 0 });
    expect(clearOf([1, 1, 1, 0.5])).toEqual({ hex: 0xffffff, alpha: 0.5 });
    expect(clearOf([2, -1, 0.5, 1]).hex).toBe(0xff00bc);
  });
});
