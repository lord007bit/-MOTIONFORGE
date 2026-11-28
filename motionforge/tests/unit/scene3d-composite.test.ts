/**
 * 3D → 2D compositing at the seam where it actually happens.
 *
 * ## Where this test looks, and why not somewhere else
 *
 * The claim is that a rendered 3D scene **is an image**, so the 2D pipeline places it, masks it,
 * fades it, blends it and orders it with no 3D-specific code. That claim is realised in the
 * **compiler**: `@mf/render`'s `compileFrame` turns a `Scene3DNode` into an `ImageOp`-carrying
 * draw, exactly as it does for an image layer.
 *
 * The CPU reference renderer deliberately renders 3D layers as empty — it has no rasteriser for a
 * lit scene, and writing one would produce a second 3D implementation whose output could only be
 * compared against itself. So this suite asserts against the compiled plan, not against reference
 * pixels; asserting against reference pixels here would be testing a renderer that is documented
 * not to draw 3D. The GPU pixel evidence for 3D itself lives in `tests/gpu/`.
 */
import { describe, expect, it } from 'vitest';
import { evaluateFrame } from '@mf/eval';
import { compileFrame } from '@mf/render';
import { createProject } from '@mf/doc';
import type { ProjectDocument } from '@mf/doc';
import type { DrawCommand, ImageOp } from '@mf/render';
import type { Scene3DRender } from '@mf/ir';

const W = 640;
const H = 360;

/** A solid colour image, straight-alpha sRGB RGBA8 — the shape the runtime produces. */
function solid(width: number, height: number, r: number, g: number, b: number, a: number): Uint8ClampedArray {
  const pixels = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i += 1) {
    pixels[i * 4] = r;
    pixels[i * 4 + 1] = g;
    pixels[i * 4 + 2] = b;
    pixels[i * 4 + 3] = a;
  }
  return pixels;
}

interface LayerSpec {
  readonly id: string;
  readonly kind: 'scene3d' | 'solid';
  readonly opacity?: number;
  readonly mask?: boolean;
}

function doc(layers: readonly LayerSpec[]): ProjectDocument {
  const base = createProject({ width: W, height: H, durationFrames: 30 });
  const composition = base.compositions[0]!;
  return {
    ...base,
    compositions: [
      {
        ...composition,
        layers: layers.map((l) => ({
          id: l.id,
          name: l.id,
          kind: l.kind,
          visible: true,
          locked: false,
          transform: { x: 0, y: 0, scaleX: 1, scaleY: 1, rotationDeg: 0, opacity: l.opacity ?? 1 },
          ...(l.mask
            ? {
                /**
                 * A document mask carries a resolved shape `geometry`, not a transform: the shape
                 * has already been composed into the layer's space by the editor. The first
                 * fixture guessed `transform` and produced an `IrMask` whose `geometry` was
                 * `undefined`, which threw deep inside the compiler as "cannot read properties of
                 * undefined (reading 'kind')" — a stack trace that points at the mask op builder
                 * and says nothing about the fixture.
                 */
                masks: [
                  {
                    id: 'm',
                    mode: 'add',
                    geometry: { kind: 'rect', x: 0, y: 0, width: W / 2, height: H / 2, cornerRadius: 0 },
                    feather: 0,
                    inverted: false,
                  },
                ],
              }
            : {}),
          ...(l.kind === 'scene3d'
            ? {
                scene: {
                  objects: [],
                  lights: [],
                  cameras: [],
                  activeCameraId: null,
                  ambientColor: [1, 1, 1],
                  ambientIntensity: 0.2,
                  background: [0, 0, 0, 0],
                  shadowsEnabled: false,
                },
              }
            : {}),
        })) as never,
      },
    ],
  } as unknown as ProjectDocument;
}

const compile = (document: ProjectDocument, renders: ReadonlyMap<string, Scene3DRender>, frame = 0) => {
  const outcome = evaluateFrame(document, frame, { scene3dRenders: renders });
  if (!outcome.ok) throw new Error(`evaluate failed: ${outcome.detail}`);
  const result = compileFrame(outcome.frame);
  /**
   * A failed compile has no `plan` at all — `CompileResult` is a discriminated union, so reading
   * `.plan` off a failure yields `undefined` and the next property access throws something
   * unrelated to the real cause. Surfacing the diagnostics turns "cannot read properties of
   * undefined" into the actual reason.
   */
  if (!result.ok) {
    throw new Error(`compile failed: ${result.diagnostics.map((d) => `${d.code}: ${d.message}`).join('; ')}`);
  }
  return result;
};

const rendersFor = (id: string, pixels: Uint8ClampedArray): ReadonlyMap<string, Scene3DRender> =>
  new Map([[id, { width: W, height: H, pixels, contentHash: 'hash:test' }]]);

/** Every draw in the plan, flattened across passes. */
function allDraws(plan: ReturnType<typeof compile>): readonly DrawCommand[] {
  const draws: DrawCommand[] = [];
  for (const pass of plan.plan.passes) {
    if (pass.kind === 'raster') draws.push(...pass.draws);
  }
  return draws;
}

describe('a 3D layer compiles to an image draw', () => {
  it('carries the rendered pixels as an ImageOp', () => {
    const plan = compile(doc([{ id: 'd', kind: 'scene3d' }]), rendersFor('d', solid(W, H, 255, 0, 0, 255)));
    const draw = allDraws(plan).find((d) => d.nodeId === 'd');

    expect(draw).toBeDefined();
    expect(draw?.image).toBeDefined();
    const image = draw!.image as ImageOp;
    // It is a real image op, not a bespoke 3D op.
    expect(image.kind).toBe('image');
    expect(image.width).toBe(W);
    expect(image.height).toBe(H);
    expect(image.pixels.length).toBe(W * H * 4);
    // And the pixels are the ones the runtime produced, unmodified.
    expect(image.pixels[0]).toBe(255);
    expect(image.pixels[1]).toBe(0);
    expect(image.pixels[3]).toBe(255);
  });

  it('uses the same asset namespace convention as other generatable sources', () => {
    const plan = compile(doc([{ id: 'd', kind: 'scene3d' }]), rendersFor('d', solid(W, H, 0, 0, 0, 255)));
    const image = allDraws(plan).find((d) => d.nodeId === 'd')?.image as ImageOp;
    expect(image.assetId).toBe('scene3d:d');
  });

  it('carries the content hash through, so an unchanged scene is not re-uploaded', () => {
    const plan = compile(doc([{ id: 'd', kind: 'scene3d' }]), rendersFor('d', solid(W, H, 0, 0, 0, 255)));
    const image = allDraws(plan).find((d) => d.nodeId === 'd')?.image as ImageOp;
    expect(image.contentHash).toBe('hash:test');
  });

  it('places the quad using the layer transform, in composition space', () => {
    /**
     * The image op's vertices are in NDC, derived from the node transform. At identity scale the
     * quad covers the whole frame, which is what `scaleX/scaleY = 1` means for a layer: its natural
     * size is the composition size.
     */
    const plan = compile(doc([{ id: 'd', kind: 'scene3d' }]), rendersFor('d', solid(W, H, 0, 0, 0, 255)));
    const draw = allDraws(plan).find((d) => d.nodeId === 'd')!;
    const xs = draw.vertices.filter((_, i) => i % 2 === 0);
    const ys = draw.vertices.filter((_, i) => i % 2 === 1);
    expect(Math.min(...xs)).toBeCloseTo(-1, 5);
    expect(Math.max(...xs)).toBeCloseTo(1, 5);
    expect(Math.min(...ys)).toBeCloseTo(-1, 5);
    expect(Math.max(...ys)).toBeCloseTo(1, 5);
  });

  it('applies layer opacity to the draw', () => {
    const plan = compile(doc([{ id: 'd', kind: 'scene3d', opacity: 0.4 }]), rendersFor('d', solid(W, H, 0, 0, 0, 255)));
    const draw = allDraws(plan).find((d) => d.nodeId === 'd')!;
    expect(draw.color.a).toBeCloseTo(0.4, 5);
  });

  it('has texture coordinates covering the whole image', () => {
    const plan = compile(doc([{ id: 'd', kind: 'scene3d' }]), rendersFor('d', solid(W, H, 0, 0, 0, 255)));
    const image = allDraws(plan).find((d) => d.nodeId === 'd')?.image as ImageOp;
    // Two components per vertex; the range must span 0..1 in both axes.
    const us = image.uvs.filter((_, i) => i % 2 === 0);
    const vs = image.uvs.filter((_, i) => i % 2 === 1);
    expect(Math.min(...us)).toBeCloseTo(0, 5);
    expect(Math.max(...us)).toBeCloseTo(1, 5);
    expect(Math.min(...vs)).toBeCloseTo(0, 5);
    expect(Math.max(...vs)).toBeCloseTo(1, 5);
  });
});

describe('ordering and 2D interplay', () => {
  it('keeps its place in paint order between 2D layers', () => {
    const plan = compile(
      doc([
        { id: 'below', kind: 'solid' },
        { id: 'd', kind: 'scene3d' },
        { id: 'above', kind: 'solid' },
      ]),
      rendersFor('d', solid(W, H, 0, 0, 0, 255)),
    );
    const order = allDraws(plan).map((d) => d.nodeId);
    expect(order).toEqual(['below', 'd', 'above']);
  });

  it('contributes mask passes for a masked 3D layer', () => {
    /**
     * Masks are the clearest test of "it is just an image": the mask machinery keys off the node,
     * not its kind, so a masked 3D layer produces the same isolation-and-composite structure a
     * masked image would.
     */
    const plan = compile(doc([{ id: 'd', kind: 'scene3d', mask: true }]), rendersFor('d', solid(W, H, 0, 0, 0, 255)));
    expect(plan.plan.passes.length).toBeGreaterThan(1);
    const draws = allDraws(plan);
    expect(draws.some((d) => d.nodeId === 'd')).toBe(true);
  });

  it('produces identical plans for repeated compiles', () => {
    const document = doc([
      { id: 'below', kind: 'solid' },
      { id: 'd', kind: 'scene3d' },
    ]);
    const renders = rendersFor('d', solid(W, H, 10, 20, 30, 255));
    const a = JSON.stringify(compile(document, renders).plan);
    const b = JSON.stringify(compile(document, renders).plan);
    expect(b).toBe(a);
  });
});

describe('a missing render is reported, not painted black', () => {
  it('emits SCENE3D_TEXTURE_MISSING and skips the draw', () => {
    /**
     * The distinction the whole design rests on: "the 3D render did not arrive" and "the 3D render
     * is black" are different facts. Painting a black rectangle would make them indistinguishable,
     * and the author would debug their scene instead of their pipeline.
     */
    const plan = compile(doc([{ id: 'd', kind: 'scene3d' }]), new Map());
    const missing = plan.diagnostics.filter((d) => d.code === 'SCENE3D_TEXTURE_MISSING');
    expect(missing).toHaveLength(1);
    expect(missing[0]?.nodeId).toBe('d');
    // No draw was emitted for the layer.
    expect(allDraws(plan).some((d) => d.nodeId === 'd')).toBe(false);
  });

  it('is a warning, not an error: the rest of the frame still compiles', () => {
    const plan = compile(
      doc([
        { id: 'ok', kind: 'solid' },
        { id: 'd', kind: 'scene3d' },
      ]),
      new Map(),
    );
    const missing = plan.diagnostics.find((d) => d.code === 'SCENE3D_TEXTURE_MISSING');
    expect(missing?.severity).toBe('warning');
    // The 2D layer above still draws.
    expect(allDraws(plan).some((d) => d.nodeId === 'ok')).toBe(true);
  });
});
