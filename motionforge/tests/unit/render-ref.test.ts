import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { IDENTITY_MAT3, linearFromSrgb, linearToSrgb, mat3FromTRS } from '@mf/ir';
import type { EvaluatedFrame, SolidNode } from '@mf/ir';
import { diffImages, REF_RENDERER_VERSION, renderReference } from '@mf/render-ref';
import { supportedFeatures, unsupportedFeatures } from '@mf/render-ref';

/**
 * Tests for the independent CPU reference renderer.
 *
 * The point of these tests is not that the renderer produces *some* output — it
 * is that it produces the *expected* output, that it is genuinely independent of
 * the GPU renderer, and that it is capable of detecting a discrepancy.
 */

const frame = (nodes: readonly SolidNode[], overrides: Partial<EvaluatedFrame> = {}): EvaluatedFrame => ({
  irVersion: 1,
  frame: 0,
  timeSeconds: 0,
  width: 64,
  height: 64,
  background: linearFromSrgb(0, 0, 0, 1),
  nodes,
  ...overrides,
});

const solid = (over: Partial<SolidNode> = {}): SolidNode => ({
  kind: 'solid-rect',
  id: 'n1',
  rect: { x: 0, y: 0, width: 32, height: 32 },
  transform: IDENTITY_MAT3,
  paint: { kind: 'solid', color: linearFromSrgb(1, 0, 0, 1) },
  opacity: 1,
  ...over,
});

const pixelAt = (img: ReturnType<typeof renderReference>, x: number, y: number): number[] => {
  const o = (y * img.width + x) * 4;
  return [img.data[o]!, img.data[o + 1]!, img.data[o + 2]!, img.data[o + 3]!];
};

describe('independence from the GPU renderer', () => {
  it('imports no GPU module and constructs no device', () => {
    const src = readFileSync(join(process.cwd(), 'packages/engine/render-ref/src/raster.ts'), 'utf8');
    const subset = readFileSync(join(process.cwd(), 'packages/engine/render-ref/src/subset.ts'), 'utf8');
    for (const text of [src, subset]) {
      // Comments may name the GPU; code must not reach for it.
      const code = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
      expect(code).not.toMatch(/@mf\/gpu/);
      expect(code).not.toMatch(/requestDevice|GPUDevice|getContext\(|navigator\.gpu/);
    }
  });

  it('declares no dependency on the GPU package', () => {
    const pkg = JSON.parse(
      readFileSync(join(process.cwd(), 'packages/engine/render-ref/package.json'), 'utf8'),
    ) as { dependencies?: Record<string, string> };
    expect(Object.keys(pkg.dependencies ?? {})).toEqual(['@mf/ir']);
    expect(pkg.dependencies?.['@mf/gpu']).toBeUndefined();
  });

  it('runs in a headless Node environment with no device present', () => {
    // `vitest` runs in Node. If this renderer needed a device, importing and
    // running it here would fail.
    // Node 21+ defines a global `navigator` (without WebGPU), so assert on the
    // capability that matters — no `navigator.gpu` — rather than on `navigator` itself.
    expect((globalThis as { navigator?: { gpu?: unknown } }).navigator?.gpu).toBeUndefined();
    const img = renderReference(frame([solid()]));
    expect(img.width).toBe(64);
  });

  it('reports a version so golden provenance can be pinned', () => {
    expect(REF_RENDERER_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
  });
});

describe('determinism', () => {
  it('produces byte-identical output across repeated runs', () => {
    const f = frame([
      solid({ id: 'a' }),
      solid({ id: 'b', rect: { x: 20, y: 20, width: 30, height: 30 }, paint: { kind: 'solid', color: linearFromSrgb(0, 1, 0, 0.5) } }),
    ]);
    const a = renderReference(f);
    const b = renderReference(f);
    expect(Array.from(a.data)).toEqual(Array.from(b.data));
    expect(diffImages(a, b).identical).toBe(true);
  });

  it('does not consult a clock', () => {
    const src = readFileSync(join(process.cwd(), 'packages/engine/render-ref/src/raster.ts'), 'utf8');
    const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    expect(code).not.toMatch(/Date\.now|performance\.now|Math\.random|setTimeout/);
  });
});

describe('supported primitives', () => {
  it('fills the background with the sRGB-encoded clear colour', () => {
    const img = renderReference(frame([], { background: linearFromSrgb(0.5, 0.5, 0.5, 1) }));
    // 0.5 sRGB is the stored value; it round-trips.
    const px = pixelAt(img, 1, 1);
    expect(px[0]).toBeGreaterThanOrEqual(126);
    expect(px[0]).toBeLessThanOrEqual(129);
    expect(px[3]).toBe(255);
  });

  it('draws an unrotated rect in the right place with the right colour', () => {
    const img = renderReference(frame([solid()]));
    // Inside: opaque red.
    expect(pixelAt(img, 16, 16)).toEqual([255, 0, 0, 255]);
    // Just outside the half-open rect on both axes.
    expect(pixelAt(img, 32, 16)).toEqual([0, 0, 0, 255]);
    expect(pixelAt(img, 16, 32)).toEqual([0, 0, 0, 255]);
    // The last covered pixel.
    expect(pixelAt(img, 31, 31)).toEqual([255, 0, 0, 255]);
  });

  it('applies a translation', () => {
    const img = renderReference(frame([solid({ transform: mat3FromTRS(16, 16, 1, 1, 0) })]));
    expect(pixelAt(img, 20, 20)).toEqual([255, 0, 0, 255]);
    expect(pixelAt(img, 4, 4)).toEqual([0, 0, 0, 255]);
  });

  it('applies a scale', () => {
    const img = renderReference(frame([solid({ transform: mat3FromTRS(0, 0, 2, 2, 0) })]));
    // Local 32x32 scaled by 2 covers 64x64.
    expect(pixelAt(img, 60, 60)).toEqual([255, 0, 0, 255]);
  });

  it('rotates about the origin, covering exactly the transformed quad', () => {
    // A 32x32 square rotated 45° (clockwise, per mat3FromTRS) about its top-left
    // corner. Local (32,0) and (0,32) both map to (+-22.63, 22.63); local (32,32)
    // maps to (0, 45.25). So the diamond's widest point is on the y=22.6 line.
    const img = renderReference(frame([solid({ transform: mat3FromTRS(0, 0, 1, 1, Math.PI / 4) })]));
    // Inside the diamond, on the axis of maximum width.
    expect(pixelAt(img, 2, 22)).toEqual([255, 0, 0, 255]);
    // The original square's bottom-right corner is NOT covered once rotated.
    expect(pixelAt(img, 31, 31)).toEqual([0, 0, 0, 255]);
    // Along the rotated axis, sampled where inverse mapping lands inside the
    // local rect: pixel (3,40) inverse-maps to local (31.1, 26.2).
    expect(pixelAt(img, 3, 40)).toEqual([255, 0, 0, 255]);
  });

  it('composites a half-opacity layer over a background', () => {
    const img = renderReference(
      frame([solid({ paint: { kind: 'solid', color: linearFromSrgb(1, 1, 1, 0.5) } })], {
        background: linearFromSrgb(0, 0, 0, 1),
      }),
    );
    // The documented contract is: encode the straight colour, then premultiply.
    // For 50% white that is linearToSrgb(1)*0.5 = 0.5 -> 127/255.
    //
    // Note this is NOT the physically-correct blend (which would give ~188):
    // premultiplying an *encoded* colour and then source-over blending is not
    // the same as blending in linear space. The reference implements the
    // documented contract so that it verifies the renderer against the
    // specification rather than against a competing opinion. The deviation from
    // physical correctness is recorded as a known limitation in the Stage 3
    // report and belongs to an owner decision, not to this oracle.
    expect(pixelAt(img, 16, 16)[0]).toBe(127);
  });

  it('respects painter order', () => {
    const img = renderReference(
      frame([
        solid({ id: 'back', paint: { kind: 'solid', color: linearFromSrgb(0, 0, 1, 1) } }),
        solid({ id: 'front', paint: { kind: 'solid', color: linearFromSrgb(1, 0, 0, 1) } }),
      ]),
    );
    // The later node wins where they overlap.
    expect(pixelAt(img, 16, 16)).toEqual([255, 0, 0, 255]);
  });

  it('leaves a fully transparent node invisible', () => {
    const img = renderReference(frame([solid({ opacity: 0 })]));
    expect(pixelAt(img, 16, 16)).toEqual([0, 0, 0, 255]);
  });

  it('draws nothing for a degenerate transform', () => {
    const img = renderReference(frame([solid({ transform: mat3FromTRS(0, 0, 0, 0, 0) })]));
    expect(pixelAt(img, 16, 16)).toEqual([0, 0, 0, 255]);
  });

  it('clips drawing that extends past the target', () => {
    const img = renderReference(frame([solid({ rect: { x: -16, y: -16, width: 96, height: 96 } })]));
    expect(pixelAt(img, 0, 0)).toEqual([255, 0, 0, 255]);
    expect(pixelAt(img, 63, 63)).toEqual([255, 0, 0, 255]);
  });
});

describe('alpha and colour semantics', () => {
  it('implements the documented encode-then-premultiply order', () => {
    // The order matters and is easy to get wrong. This pins it:
    //   documented contract -> linearToSrgb(1.0) * 0.5       = 0.4999… -> 127
    //   encode-then-halve   -> linearToSrgb(0.5) * 0.5       = 0.368  -> 94
    // (linearToSrgb(1.0) is 0.49999999999999994 in double precision, so the
    // contract value rounds to 127, not 128. Pinning the exact byte is the
    // point: it is what a GPU comparison has to match.)
    // The two disagree by a large margin, so this test fails loudly if the
    // order is ever changed.
    const img = renderReference(
      frame([solid({ paint: { kind: 'solid', color: linearFromSrgb(1, 0, 0, 0.5) } })], {
        background: linearFromSrgb(0, 0, 0, 1),
      }),
    );
    const r = pixelAt(img, 16, 16)[0]!;
    const encodeThenHalve = Math.round(linearToSrgb(0.5) * 0.5 * 255);
    expect(r).toBe(127);
    expect(Math.abs(r - encodeThenHalve)).toBeGreaterThan(20);
  });

  it('accumulates alpha when stacking translucent layers', () => {
    const img = renderReference(
      frame([
        solid({ paint: { kind: 'solid', color: linearFromSrgb(1, 1, 1, 0.5) } }),
        solid({ paint: { kind: 'solid', color: linearFromSrgb(1, 1, 1, 0.5) } }),
      ], { background: linearFromSrgb(0, 0, 0, 1) }),
    );
    const first = renderReference(
      frame([solid({ paint: { kind: 'solid', color: linearFromSrgb(1, 1, 1, 0.5) } })], {
        background: linearFromSrgb(0, 0, 0, 1),
      }),
    );
    // Two half-opacity layers must be brighter than one.
    expect(pixelAt(img, 16, 16)[0]!).toBeGreaterThan(pixelAt(first, 16, 16)[0]!);
  });
});

describe('unsupported operations are reported, not silently skipped', () => {
  it('records an unsupported node kind', () => {
    const bogus = { ...solid(), kind: 'text' } as unknown as SolidNode;
    const img = renderReference(frame([bogus]));
    expect(img.unsupported).toHaveLength(1);
    expect(img.unsupported[0]!.feature).toBe('text');
  });

  it('documents which features are in and out of scope', () => {
    expect(supportedFeatures()).toContain('solid-rect');
    expect(supportedFeatures()).toContain('alpha compositing');
    expect(supportedFeatures()).toContain('antialiasing');
    expect(unsupportedFeatures()).not.toContain('antialiasing');
    expect(unsupportedFeatures()).toContain('3D');
  });
});

describe('detection power', () => {
  /**
   * An oracle that agrees with everything is worthless. These prove the
   * comparison can actually fail.
   */
  it('detects a wrong colour', () => {
    const a = renderReference(frame([solid()]));
    const b = renderReference(frame([solid({ paint: { kind: 'solid', color: linearFromSrgb(0, 1, 0, 1) } })]));
    const d = diffImages(a, b);
    expect(d.identical).toBe(false);
    expect(d.differingPixels).toBeGreaterThan(0);
    expect(d.maxChannelDelta).toBeGreaterThan(200);
  });

  it('detects a one-pixel position error', () => {
    const a = renderReference(frame([solid()]));
    const b = renderReference(frame([solid({ transform: mat3FromTRS(1, 0, 1, 1, 0) })]));
    expect(diffImages(a, b).identical).toBe(false);
  });

  it('detects a wrong layer order', () => {
    const red = solid({ id: 'r', paint: { kind: 'solid', color: linearFromSrgb(1, 0, 0, 1) } });
    const blue = solid({ id: 'b', paint: { kind: 'solid', color: linearFromSrgb(0, 0, 1, 1) } });
    const a = renderReference(frame([red, blue]));
    const b = renderReference(frame([blue, red]));
    expect(diffImages(a, b).differingPixels).toBeGreaterThan(0);
  });

  it('reports coordinates of differing pixels so a failure is diagnosable', () => {
    const a = renderReference(frame([solid()]));
    const b = renderReference(frame([solid({ transform: mat3FromTRS(8, 0, 1, 1, 0) })]));
    const d = diffImages(a, b);
    expect(d.samples.length).toBeGreaterThan(0);
    expect(d.samples[0]).toHaveProperty('x');
    expect(d.samples[0]).toHaveProperty('y');
  });

  it('tolerance suppresses sub-threshold differences but not real ones', () => {
    const a = renderReference(frame([solid()]));
    const shifted = renderReference(frame([solid({ transform: mat3FromTRS(16, 0, 1, 1, 0) })]));
    expect(diffImages(a, shifted, 0).identical).toBe(false);
    // A generous tolerance still cannot hide a 16-pixel shift.
    expect(diffImages(a, shifted, 200).differingPixels).toBeGreaterThan(0);
  });
});
