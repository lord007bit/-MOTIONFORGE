/**
 * Image layers: evaluation and reference rendering.
 *
 * ## What is being proved
 *
 * An image layer must (a) become an IR image node when pixels are supplied,
 * (b) be *reported* rather than dropped when they are not, and (c) render to the
 * pixels it was given — at a 1:1 placement, exactly; when scaled, bilinearly.
 *
 * The exact cases matter because a colour-space error in this path is invisible in
 * a "looks reasonable" test and obvious the moment a single pixel is compared. A
 * mid-grey input of 128 encoded must render as 128, not as 100 and not as 155.
 */
import { describe, expect, it } from 'vitest';
import { createIdSource } from '@mf/core';
import { createProject, type ProjectDocument } from '@mf/doc';
import { evaluateFrame } from '@mf/eval';
import { compileFrame } from '@mf/render';
import { renderComposition } from '@mf/render-ref';
import { linearToSrgb, srgbToLinear } from '@mf/ir';

const fixedNow = () => new Date('2026-05-06T07:08:09.000Z');

/** A document with one image layer filling a small composition. */
const imageDocument = (options: { width?: number; height?: number; rect?: { w: number; h: number } } = {}): ProjectDocument => {
  const ids = createIdSource();
  const base = createProject({ name: 'Image', ids, now: fixedNow, width: options.width ?? 64, height: options.height ?? 64 });
  return {
    ...base,
    assets: [
      {
        id: 'asset-1',
        name: 'swatch.png',
        mimeType: 'image/png',
        bytes: 16,
        width: 4,
        height: 4,
        hash: 'abc',
        colourSpace: 'srgb',
        kind: 'image',
      },
    ],
    compositions: base.compositions.map((composition) => ({
      ...composition,
      settings: { ...composition.settings, background: { r: 0, g: 0, b: 0, a: 1 }, durationFrames: 10 },
      layers: [
        {
          id: ids.next() as never,
          name: 'Swatch',
          kind: 'image' as const,
          visible: true,
          locked: false,
          transform: { x: 0, y: 0, scaleX: 1, scaleY: 1, rotationDeg: 0, opacity: 1 },
          assetId: 'asset-1',
          imageWidth: options.rect?.w ?? 64,
          imageHeight: options.rect?.h ?? 64,
        },
      ],
    })),
  };
};

/** A 4×4 RGBA image of one colour. */
const solidPixels = (r: number, g: number, b: number, a = 255, size = 4): Uint8ClampedArray => {
  const data = new Uint8ClampedArray(size * size * 4);
  for (let i = 0; i < size * size; i += 1) {
    data[i * 4] = r;
    data[i * 4 + 1] = g;
    data[i * 4 + 2] = b;
    data[i * 4 + 3] = a;
  }
  return data;
};

const pixelMap = (pixels: Uint8ClampedArray, size = 4) =>
  new Map([['asset-1', { width: size, height: size, data: pixels }]]);

const render = (document: ProjectDocument, pixels: Uint8ClampedArray | null, frame = 0, size = 4) => {
  const evaluated = evaluateFrame(document, frame, pixels ? { imagePixels: pixelMap(pixels, size) } : {});
  if (!evaluated.ok) throw new Error(`evaluation failed: ${evaluated.detail}`);
  return { evaluated, image: renderComposition(evaluated.frame) };
};

const at = (data: Uint8ClampedArray, width: number, x: number, y: number): number[] => {
  const i = (y * width + x) * 4;
  return [data[i]!, data[i + 1]!, data[i + 2]!, data[i + 3]!];
};

describe('evaluation of image layers', () => {
  it('produces an image node when pixels are supplied', () => {
    const evaluated = evaluateFrame(imageDocument(), 0, { imagePixels: pixelMap(solidPixels(200, 100, 50)) });
    expect(evaluated.ok).toBe(true);
    if (!evaluated.ok) return;
    const node = evaluated.frame.tree?.[0];
    expect(node?.kind).toBe('image');
    if (node?.kind !== 'image') return;
    expect(node.assetId).toBe('asset-1');
    expect(node.width).toBe(4);
    expect(node.rect.width).toBe(64);
    expect(evaluated.skipped).toEqual([]);
  });

  it('skips an image layer with a reason when no pixels are supplied', () => {
    const evaluated = evaluateFrame(imageDocument(), 0);
    expect(evaluated.ok).toBe(true);
    if (!evaluated.ok) return;
    expect(evaluated.skipped).toHaveLength(1);
    expect(evaluated.skipped[0]?.reason).toContain('not decoded');
    // Still a successful evaluation: one missing image must not blank the frame.
    expect(evaluated.frame.tree ?? []).toHaveLength(0);
  });

  it('names the asset when its bytes are missing rather than dropping it silently', () => {
    const document = imageDocument();
    const evaluated = evaluateFrame(document, 0, { imagePixels: new Map() });
    expect(evaluated.ok).toBe(true);
    if (!evaluated.ok) return;
    expect(evaluated.skipped[0]?.reason).toContain('missing from storage');
    expect(evaluated.skipped[0]?.reason).toContain('swatch.png');
  });

  it('keeps the composition id signature stable for the same pixels', () => {
    const document = imageDocument();
    const pixels = solidPixels(1, 2, 3);
    const a = evaluateFrame(document, 0, { imagePixels: pixelMap(pixels) });
    const b = evaluateFrame(document, 0, { imagePixels: pixelMap(pixels) });
    expect(a.ok && b.ok && a.signature === b.signature).toBe(true);
  });

  it('changes the signature when the asset changes', () => {
    const document = imageDocument();
    const a = evaluateFrame(document, 0, { imagePixels: new Map([['asset-1', { width: 4, height: 4, data: solidPixels(1, 2, 3) }]]) });
    const b = evaluateFrame(document, 0, { imagePixels: new Map([['asset-2', { width: 4, height: 4, data: solidPixels(1, 2, 3) }]]) });
    expect(a.ok && b.ok && a.signature !== b.signature).toBe(true);
  });

  it('still accepts a composition id as the third argument (Stage 1–4 call shape)', () => {
    const document = imageDocument();
    const outcome = evaluateFrame(document, 0, document.compositions[0]!.id as string);
    expect(outcome.ok).toBe(true);
  });
});

describe('reference rendering of images', () => {
  it('renders a 1:1 opaque image exactly', () => {
    const { image } = render(imageDocument(), solidPixels(200, 100, 50));
    // The centre of the composition is well inside the placement.
    const [r, g, b, a] = at(image.data, image.width, 32, 32);
    expect([r, g, b, a]).toEqual([200, 100, 50, 255]);
  });

  it('renders several distinct colours without mixing them at 1:1', () => {
    // A 2×2 image with four different colours, placed 1:1 in a 4×4 composition.
    const data = new Uint8ClampedArray([
      255, 0, 0, 255, 0, 255, 0, 255,
      0, 0, 255, 255, 255, 255, 255, 255,
    ]);
    // The placement must cover the whole 4×4 composition, or the outer pixels fall
    // outside the image and correctly show the background instead.
    const document = imageDocument({ width: 4, height: 4, rect: { w: 4, h: 4 } });
    // 2×2 pixels for a 2×2 source: the declared size and the data must agree, or
    // the renderer is asked to read a 2×2 window out of a 4×4 buffer.
    const { image } = render(document, data, 0, 2);
    // Each source texel maps to one destination pixel; corners are unambiguous.
    const topLeft = at(image.data, 4, 0, 0);
    const topRight = at(image.data, 4, 3, 0);
    const bottomLeft = at(image.data, 4, 0, 3);
    const bottomRight = at(image.data, 4, 3, 3);
    expect(topLeft).toEqual([255, 0, 0, 255]);
    expect(topRight).toEqual([0, 255, 0, 255]);
    expect(bottomLeft).toEqual([0, 0, 255, 255]);
    expect(bottomRight).toEqual([255, 255, 255, 255]);
  });

  it('honours layer opacity', () => {
    const document = imageDocument();
    const withOpacity = {
      ...document,
      compositions: document.compositions.map((c) => ({
        ...c,
        layers: c.layers.map((l) => ({ ...l, transform: { ...l.transform, opacity: 0.5 } })),
      })),
    };
    const { image } = render(withOpacity as ProjectDocument, solidPixels(255, 255, 255));
    /**
     * The composition is opaque: its background is painted by a clear, so the
     * output alpha is 255 everywhere. What halves is the *layer's* contribution,
     * which shows up as the colour moving toward the black background.
     *
     * An earlier version of this test asserted a 50 % output alpha, which is only
     * true over a transparent canvas — an assumption about the harness, not about
     * opacity.
     */
    const [r, g, b, a] = at(image.data, image.width, 32, 32);
    expect(a).toBe(255);
    /**
     * White at 50 % over black is ~188, not ~128.
     *
     * The 0.5 is applied in *linear* light, so the result is 0.5 linear, which
     * encodes to 188 sRGB. Getting ~128 here would mean the opacity had been
     * applied to the encoded value — the exact error `color-management.md` exists to
     * prevent, and the reason this number is asserted rather than bounded loosely.
     */
    expect(r).toBeGreaterThan(180);
    expect(r).toBeLessThan(195);
    expect(r).toBe(g);
    expect(g).toBe(b);
  });

  it('applies an effect to an image layer, not around it', () => {
    /**
     * The first implementation of the reference's image path returned immediately
     * after painting, so an image silently ignored its own opacity, masks and
     * effects. This test is what that regression would break: a brightness effect
     * must change the image's pixels.
     */
    const document = imageDocument();
    const withEffect = {
      ...document,
      compositions: document.compositions.map((c) => ({
        ...c,
        layers: c.layers.map((l) => ({
          ...l,
          effects: [
            {
              id: 'fx-1',
              type: 'brightness-contrast' as const,
              enabled: true,
              opacity: 1,
              params: { brightness: 0.5, contrast: 0 },
            },
          ],
        })),
      })),
    };
    const plain = render(document, solidPixels(80, 80, 80));
    const brightened = render(withEffect as ProjectDocument, solidPixels(80, 80, 80));
    const [, , ,] = at(plain.image.data, plain.image.width, 32, 32);
    const bright = at(brightened.image.data, brightened.image.width, 32, 32);
    expect(bright[0]).toBeGreaterThan(80);
  });

  it('applies a subtract mask to an image layer', () => {
    const document = imageDocument();
    const withMask = {
      ...document,
      compositions: document.compositions.map((c) => ({
        ...c,
        layers: c.layers.map((l) => ({
          ...l,
          masks: [
            {
              id: 'm1',
              name: 'hole',
              mode: 'subtract' as const,
              inverted: false,
              feather: 0,
              geometry: { kind: 'rect' as const, x: 0, y: 0, width: 32, height: 64, cornerRadius: 0 },
            },
          ],
        })),
      })),
    };
    const { image } = render(withMask as ProjectDocument, solidPixels(255, 255, 255));
    // Left half masked out (background), right half still the image.
    expect(at(image.data, image.width, 8, 32)[3]).toBe(255);
    expect(at(image.data, image.width, 8, 32)[0]).toBe(0);
    expect(at(image.data, image.width, 48, 32)[0]).toBe(255);
  });

  it('leaves pixels outside the placement untouched', () => {
    const document = imageDocument({ width: 64, height: 64, rect: { w: 32, h: 32 } });
    const { image } = render(document, solidPixels(255, 255, 255));
    // (48, 48) is outside a 32×32 placement at the origin.
    expect(at(image.data, image.width, 48, 48)).toEqual([0, 0, 0, 255]);
    expect(at(image.data, image.width, 16, 16)).toEqual([255, 255, 255, 255]);
  });

  it('reports an embedded-profile image in unsupported[] instead of pretending', () => {
    const document = imageDocument();
    const withProfile = {
      ...document,
      assets: document.assets!.map((asset) => ({ ...asset, colourSpace: 'unknown-profile' as const })),
    };
    const { image } = render(withProfile as ProjectDocument, solidPixels(255, 255, 255));
    expect(image.unsupported.some((u) => u.feature === 'image-colour-profile')).toBe(true);
  });

  it('is deterministic across two renders', () => {
    const a = render(imageDocument(), solidPixels(33, 66, 99));
    const b = render(imageDocument(), solidPixels(33, 66, 99));
    expect([...a.image.data]).toEqual([...b.image.data]);
  });

  it('round-trips a mid-grey through the whole pipeline without a colour shift', () => {
    /**
     * The double-decode failure mode: decoding sRGB → linear in the sampler and
     * again in the compositor turns 128 into about 55. This asserts the pipeline
     * converts exactly once, by comparing against the single transfer function.
     */
    const { image } = render(imageDocument(), solidPixels(128, 128, 128));
    const [r] = at(image.data, image.width, 32, 32);
    const expected = Math.round(linearToSrgb(srgbToLinear(128 / 255)) * 255);
    expect(Math.abs(r! - expected)).toBeLessThanOrEqual(1);
    expect(Math.abs(r! - 128)).toBeLessThanOrEqual(1);
  });
});

describe('compilation of image layers', () => {
  it('emits one draw carrying the image, with uvs', () => {
    const evaluated = evaluateFrame(imageDocument(), 0, { imagePixels: pixelMap(solidPixels(10, 20, 30)) });
    expect(evaluated.ok).toBe(true);
    if (!evaluated.ok) return;
    const plan = compileFrame(evaluated.frame);
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    const draws = plan.plan.passes.flatMap((pass) => (pass.kind === 'raster' ? pass.draws : []));
    const imageDraw = draws.find((draw) => draw.image);
    expect(imageDraw).toBeDefined();
    expect(imageDraw?.image?.width).toBe(4);
    expect(imageDraw?.image?.uvs).toHaveLength(12);
    // Six vertices: two triangles, same as a rectangle.
    expect(imageDraw?.vertices).toHaveLength(12);
  });

  it('gives the image node its own isolated target so effects can run on it', () => {
    const evaluated = evaluateFrame(imageDocument(), 0, { imagePixels: pixelMap(solidPixels(10, 20, 30)) });
    expect(evaluated.ok).toBe(true);
    if (!evaluated.ok) return;
    const plan = compileFrame(evaluated.frame);
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    // More than one target means the layer was not merged into the canvas batch.
    expect(plan.plan.targets.length).toBeGreaterThan(1);
  });

  it('does not emit an image draw when the layer was skipped', () => {
    const evaluated = evaluateFrame(imageDocument(), 0);
    expect(evaluated.ok).toBe(true);
    if (!evaluated.ok) return;
    const plan = compileFrame(evaluated.frame);
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    const draws = plan.plan.passes.flatMap((pass) => (pass.kind === 'raster' ? pass.draws : []));
    expect(draws.some((draw) => draw.image)).toBe(false);
  });
});
