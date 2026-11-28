/**
 * 3D evaluation — determinism, and the "no second animation authority" claim.
 *
 * The claim under test: every animated 3D value is resolved by `@mf/anim`'s single
 * `sampleTrack`, exactly like a 2D transform. There is no mixer, no clock, no interpolation
 * written for 3D. If that were false, the same document would produce two different pictures
 * depending on how it was played back, and the render would stop being reproducible.
 *
 * The second claim: the evaluated node is a plain data structure — numbers and arrays — with the
 * rendered pixels attached separately. That is what makes the graph buildable outside a
 * render loop and testable without a GPU.
 */
import { describe, expect, it } from 'vitest';
import { evaluateFrame } from '@mf/eval';
import { createProject } from '@mf/doc';
import type { ProjectDocument } from '@mf/doc';
import type { Scene3DNode } from '@mf/ir';

/** A document with one 3D layer, built explicitly because `addLayer` cannot carry a scene. */
function docWith3d(objects: readonly Record<string, unknown>[], tracks: readonly Record<string, unknown>[] = []): ProjectDocument {
  const base = createProject({ width: 800, height: 450, durationFrames: 60 });
  const composition = base.compositions[0]!;
  return {
    ...base,
    compositions: [
      {
        ...composition,
        layers: [
          {
            id: 'layer3d',
            name: '3D',
            kind: 'scene3d',
            visible: true,
            locked: false,
            transform: { position: [0, 0], scale: [1, 1], rotationDeg: 0, anchor: [0, 0], opacity: 1 } as never,
            scene: {
              objects,
              lights: [],
              cameras: [],
              activeCameraId: null,
              ambientColor: [1, 1, 1],
              ambientIntensity: 0.3,
              background: [0, 0, 0, 0],
              shadowsEnabled: false,
            },
          } as never,
        ],
        tracks: tracks as never,
      },
    ],
  } as unknown as ProjectDocument;
}

const box = (id: string, position: [number, number, number] = [0, 0, 0]): Record<string, unknown> => ({
  id,
  name: id,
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
  transform: { position, rotationDeg: [0, 0, 0], scale: [1, 1, 1] },
  visible: true,
  castShadow: false,
  receiveShadow: false,
  parentId: null,
});

const first3d = (doc: ProjectDocument, frame: number): Scene3DNode => {
  const outcome = evaluateFrame(doc, frame);
  if (!outcome.ok) throw new Error(`evaluate failed: ${outcome.detail}`);
  // `EvaluatedFrame.nodes` is the painter's-order leaf list (IR v2), not a layer list.
  const node = outcome.frame.nodes.find((n) => n.kind === 'scene3d');
  if (!node) throw new Error('no scene3d layer in the evaluated frame');
  return node as Scene3DNode;
};

describe('3D evaluation is deterministic', () => {
  it('produces byte-identical results for the same frame evaluated twice', () => {
    const doc = docWith3d([box('a', [1, 2, 3]), box('b')]);
    const first = JSON.stringify(first3d(doc, 12));
    const second = JSON.stringify(first3d(doc, 12));
    expect(second).toBe(first);
  });

  it('produces identical results regardless of evaluation order', () => {
    /**
     * The bug this catches: an evaluator that accumulates state across frames. Evaluating frame
     * 30 before frame 10 must not change frame 10's answer — otherwise scrubbing the timeline
     * backwards shows a different animation from scrubbing forwards.
     */
    const doc = docWith3d([box('a')]);
    const forward = first3d(doc, 10);
    first3d(doc, 30);
    first3d(doc, 45);
    const afterJumping = first3d(doc, 10);
    expect(JSON.stringify(afterJumping)).toBe(JSON.stringify(forward));
  });

  it('carries the scene size onto the node so a render is reproducible from IR alone', () => {
    const node = first3d(docWith3d([box('a')]), 0);
    expect(node.width).toBe(800);
    expect(node.height).toBe(450);
  });

  it('leaves rendered pixels null until something renders the scene', () => {
    /**
     * Evaluation does not render. The node carries the scene; the pixels arrive later, from the
     * renderer, through `EvaluateOptions.scene3dRenders`. A non-null `rendered` here would mean
     * evaluation had reached for a GPU.
     */
    const node = first3d(docWith3d([box('a')]), 0);
    expect(node.rendered).toBeNull();
  });
});

describe('3D animation resolves through @mf/anim', () => {
  it('applies a position track to the object transform', () => {
    /**
     * A track on `object.a.position.x` from 0 at frame 0 to 10 at frame 10: the midpoint is
     * checked because a naive implementation that only applied keys at exact frames would
     * return 0 or 10 and pass a test that only checked endpoints.
     */
    const doc = docWith3d(
      [box('a')],
      [
        {
          layerId: 'layer3d',
          property: 'object.a.position.x',
          keys: [
            { frame: 0, value: 0, interpolation: 'linear' },
            { frame: 10, value: 10, interpolation: 'linear' },
          ],
        },
      ],
    );
    expect(first3d(doc, 0).objects[0]?.position[0]).toBeCloseTo(0, 6);
    expect(first3d(doc, 10).objects[0]?.position[0]).toBeCloseTo(10, 6);
    expect(first3d(doc, 5).objects[0]?.position[0]).toBeCloseTo(5, 6);
  });

  it('keeps the static value where no track exists', () => {
    const doc = docWith3d(
      [box('a', [4, 5, 6])],
      [
        {
          layerId: 'layer3d',
          property: 'object.a.position.x',
          keys: [
            { frame: 0, value: 0, interpolation: 'linear' },
            { frame: 10, value: 10, interpolation: 'linear' },
          ],
        },
      ],
    );
    const node = first3d(doc, 5);
    // x is animated; y and z keep the authored values.
    expect(node.objects[0]?.position[1]).toBe(5);
    expect(node.objects[0]?.position[2]).toBe(6);
  });

  it('animates a light intensity', () => {
    const base = docWith3d([]);
    const composition = base.compositions[0]!;
    const withLight = {
      ...base,
      compositions: [
        {
          ...composition,
          layers: composition.layers.map((layer) => ({
            ...layer,
            scene: {
              ...(layer as unknown as { scene: Record<string, unknown> }).scene,
              lights: [
                {
                  id: 'key',
                  name: 'key',
                  light: { kind: 'directional', color: [1, 1, 1], intensity: 1, castShadow: false },
                  transform: { position: [0, 1, 0], rotationDeg: [0, 0, 0], scale: [1, 1, 1] },
                  visible: true,
                },
              ],
            },
          })),
          tracks: [
            {
              layerId: 'layer3d',
              property: 'light.key.light.intensity',
              keys: [
                { frame: 0, value: 0, interpolation: 'linear' },
                { frame: 10, value: 2, interpolation: 'linear' },
              ],
            },
          ],
        },
      ],
    } as unknown as ProjectDocument;

    /**
     * Frame 2, not frame 5.
     *
     * The first version checked frame 5, where a linear ramp from 0 to 2 happens to pass through
     * the authored static intensity of 1 — so the test passed whether or not the track was
     * applied. A test that cannot fail for the right reason is a liability; this one picks a
     * frame where the animated value (0.4) is unmistakably different from the static (1).
     */
    expect(first3d(withLight, 2).lights[0]?.intensity).toBeCloseTo(0.4, 6);
  });

  it('animates a camera fov', () => {
    const base = docWith3d([]);
    const composition = base.compositions[0]!;
    const withCamera = {
      ...base,
      compositions: [
        {
          ...composition,
          layers: composition.layers.map((layer) => ({
            ...layer,
            scene: {
              ...(layer as unknown as { scene: Record<string, unknown> }).scene,
              cameras: [
                {
                  id: 'cam',
                  name: 'cam',
                  camera: { kind: 'perspective', fovDeg: 45, near: 0.1, far: 1000 },
                  transform: { position: [0, 0, 5], rotationDeg: [0, 0, 0], scale: [1, 1, 1] },
                  target: [0, 0, 0],
                },
              ],
              activeCameraId: 'cam',
            },
          })),
          tracks: [
            {
              layerId: 'layer3d',
              property: 'camera.cam.camera.fov',
              keys: [
                { frame: 0, value: 20, interpolation: 'linear' },
                { frame: 10, value: 60, interpolation: 'linear' },
              ],
            },
          ],
        },
      ],
    } as unknown as ProjectDocument;

    expect(first3d(withCamera, 5).cameras[0]?.fovDeg).toBeCloseTo(40, 6);
  });
});

describe('the 3D track family reaches the resolver (regression)', () => {
  it('is not dropped by track narrowing', () => {
    /**
     * The bug this test exists for: `narrowDocumentTracks` is the single boundary where a
     * document track becomes an animatable one, and it dropped every 3D path as "not animatable
     * in this build". The 3D resolver downstream was correct and never received a track, so a
     * 3D layer with a fully specified animation evaluated to the static pose at every frame.
     *
     * Nothing crashed and nothing warned — the scene simply did not move. A warning would have
     * been in `rejected`, but no caller surfaces it, so the honest test is the one that checks
     * the value at a frame where animation and static differ.
     */
    const doc = docWith3d(
      [box('a', [0, 0, 0])],
      [
        {
          layerId: 'layer3d',
          property: 'object.a.rotation.y',
          keys: [
            { frame: 0, value: 0, interpolation: 'linear' },
            { frame: 10, value: 90, interpolation: 'linear' },
          ],
        },
      ],
    );
    expect(first3d(doc, 5).objects[0]?.rotationDeg[1]).toBeCloseTo(45, 6);
  });

  it('still rejects a path that names no known 3D property', () => {
    // Narrowing must stay a filter, not a rubber stamp: a typo must not become an animation.
    const doc = docWith3d(
      [box('a')],
      [
        {
          layerId: 'layer3d',
          property: 'object.a.position.w',
          keys: [{ frame: 0, value: 1, interpolation: 'linear' }],
        },
      ],
    );
    expect(first3d(doc, 0).objects[0]?.position[0]).toBe(0);
  });
});
