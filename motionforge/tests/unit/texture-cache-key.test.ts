/**
 * R2.4 / BUG-03 — the texture cache key must change whenever the pixels do.
 *
 * The GPU executor caches textures under `assetId:contentHash` and re-uploads only when that key
 * changes. Before R2 `contentHash` sampled one byte in 32 — the red byte of every 8th pixel — so a
 * graph or image change touching any other byte kept the key and the viewport showed a stale
 * texture. Written failing first; `docs/renovation/R2_RESULTS.md` records the mutation check.
 */
import { describe, expect, it } from 'vitest';
import { addLayer, createProject, type ProjectDocument } from '@mf/doc';
import { createIdSource } from '@mf/core';
import { evaluateFrame, type ImagePixel } from '@mf/eval';
import { compileFrame } from '@mf/render';

const W = 16;
const H = 16;

function imageDoc(): ProjectDocument {
  const ids = createIdSource();
  const base = addLayer(createProject({ ids, name: 'Texture key', width: 64, height: 64 }), { ids, name: 'Photo', kind: 'solid' });
  const layer = { ...base.compositions[0]!.layers[0]!, kind: 'image', assetId: 'a1', imageWidth: W, imageHeight: H };
  return {
    ...base,
    assets: [{ id: 'a1', name: 'photo.png', width: W, height: H, colourSpace: 'srgb' }],
    compositions: [{ ...base.compositions[0]!, layers: [layer] }],
  } as unknown as ProjectDocument;
}

function keyFor(pixels: ImagePixel): string {
  const result = evaluateFrame(imageDoc(), 0, { imagePixels: new Map([['a1', pixels]]) });
  if (!result.ok) throw new Error(result.detail);
  const compiled = compileFrame(result.frame);
  if (!compiled.ok) throw new Error('compile failed');
  const draws = compiled.plan.passes.flatMap((p) => (p.kind === 'raster' ? p.draws : []));
  const image = draws.find((d) => d.image)?.image;
  if (!image) throw new Error('no image draw');
  return `${image.assetId}:${image.contentHash}`;
}

const grey = (): Uint8ClampedArray => new Uint8ClampedArray(W * H * 4).fill(128);

describe('texture cache key (BUG-03)', () => {
  it('changes when only the green channel changes', () => {
    const before = grey();
    const after = grey();
    for (let i = 1; i < after.length; i += 4) after[i] = 20; // every green byte
    expect(keyFor({ width: W, height: H, data: after })).not.toBe(keyFor({ width: W, height: H, data: before }));
  });

  it('changes when a single unsampled byte changes', () => {
    const after = grey();
    after[5 * 4 + 2] = 0; // blue of pixel 5
    expect(keyFor({ width: W, height: H, data: after })).not.toBe(keyFor({ width: W, height: H, data: grey() }));
  });

  it('is equal for equal content in different buffers, so uploads still deduplicate', () => {
    expect(keyFor({ width: W, height: H, data: grey() })).toBe(keyFor({ width: W, height: H, data: grey() }));
  });

  it('uses a producer-issued revision when one is supplied, without reading the pixels', () => {
    const a = keyFor({ width: W, height: H, data: grey(), revision: 'rev-1' } as ImagePixel);
    const b = keyFor({ width: W, height: H, data: grey(), revision: 'rev-2' } as ImagePixel);
    expect(a).not.toBe(b);
    expect(a).toContain('rev-1');
  });
});
