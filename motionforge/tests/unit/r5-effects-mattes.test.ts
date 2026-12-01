/**
 * R5.3 / R5.4: the reference semantics of track mattes and of the glow, gradient-ramp, fill and
 * tint effects (spec `effects-and-blending.md` §3.2 and §5.6), and the plan passes that carry them
 * to the GPU.
 *
 * The GPU half — the same images through WGSL — is `tests/gpu/reference-comparison.spec.ts`
 * (`matte: …`, `effect: glow …`, `effect: gradient ramp …`, `effect: fill …`, `effect: tint …`).
 * These tests pin what the reference computes, so a parity pass cannot agree on a wrong answer.
 */
import { describe, expect, it } from 'vitest';
import type { EvaluatedFrame, IrEffect, IrTrackMatte, SceneNode, ShapeNode } from '@mf/ir';
import { linearFromSrgb, mat3FromTRS } from '@mf/ir';
import { compileFrame, type RenderPass } from '@mf/render';
import { renderComposition } from '@mf/render-ref';

const W = 64;
const H = 32;

type Rgba = { r: number; g: number; b: number; a: number };

const rect = (id: string, x: number, width: number, fill: Rgba, extra: Partial<ShapeNode> = {}): ShapeNode => ({
  kind: 'shape',
  id,
  geometry: { kind: 'rect', x, y: 0, width, height: H, cornerRadius: 0 },
  transform: mat3FromTRS(0, 0, 1, 1, 0),
  fill,
  stroke: null,
  opacity: 1,
  masks: [],
  effects: [],
  blend: 'normal',
  ...extra,
});

const frameOf = (...nodes: SceneNode[]): EvaluatedFrame => ({
  irVersion: 2,
  frame: 0,
  timeSeconds: 0,
  width: W,
  height: H,
  background: linearFromSrgb(0, 0, 0, 0),
  nodes,
  tree: nodes,
});

const fx = (type: IrEffect['type'], params: Record<string, number>, extra: Partial<IrEffect> = {}): IrEffect => ({
  id: `fx-${type}`,
  type,
  enabled: true,
  opacity: 1,
  params,
  ...extra,
});

const WHITE: Rgba = { r: 1, g: 1, b: 1, a: 1 };

/** RGBA8 (sRGB-encoded) at (x, 16). */
const px = (frame: EvaluatedFrame, x: number, y = 16): [number, number, number, number] => {
  const d = renderComposition(frame).data;
  const i = (y * W + x) * 4;
  return [d[i]!, d[i + 1]!, d[i + 2]!, d[i + 3]!];
};

/** sRGB byte of a linear value — the output transform. */
const encF = (v: number): number => (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055);
const enc = (v: number): number => Math.round(255 * encF(v));
/** The output byte of straight linear `v` at alpha `a`: encoded first, then premultiplied (colour-management §6). */
const encA = (v: number, a: number): number => Math.round(255 * encF(v) * a);

describe('track mattes in the reference renderer (R5.3, spec §3.2)', () => {
  /** A white subject over the whole frame, matted by a rect over x 0..32 of the given colour. */
  const matted = (mode: IrTrackMatte['mode'], matteFill: Rgba, matteExtra: Partial<ShapeNode> = {}) =>
    frameOf(rect('subject', 0, W, WHITE, { matte: { mode, source: rect('matte', 0, 32, matteFill, matteExtra) } }));

  it('alpha shows the subject where the matte is opaque, and alpha-inverted where it is not', () => {
    expect(px(matted('alpha', WHITE), 8)[3]).toBe(255);
    expect(px(matted('alpha', WHITE), 48)[3]).toBe(0);
    expect(px(matted('alpha-inverted', WHITE), 8)[3]).toBe(0);
    expect(px(matted('alpha-inverted', WHITE), 48)[3]).toBe(255);
  });

  it('luma uses the matte’s Rec. 709 luminance, not its alpha', () => {
    // An opaque pure-red matte: alpha 1, luminance 0.2126.
    const red: Rgba = { r: 1, g: 0, b: 0, a: 1 };
    const luma = px(matted('luma', red), 8);
    expect(luma[3]).toBe(Math.round(0.2126 * 255));
    const inverted = px(matted('luma-inverted', red), 8);
    expect(inverted[3]).toBe(Math.round((1 - 0.2126) * 255));
    // Outside the matte the luminance is 0: luma hides, luma-inverted shows.
    expect(px(matted('luma', red), 48)[3]).toBe(0);
    expect(px(matted('luma-inverted', red), 48)[3]).toBe(255);
  });

  it('the matte is the matte layer as it would draw: its own opacity applies', () => {
    expect(px(matted('alpha', WHITE, { opacity: 0.5 }), 8)[3]).toBe(128);
  });

  it('multiplies all four premultiplied channels, so the colour is unchanged where it shows', () => {
    const orange: Rgba = { r: 0.9, g: 0.3, b: 0.1, a: 1 };
    const half: Rgba = { r: 1, g: 1, b: 1, a: 0.5 };
    const frame = frameOf(rect('subject', 0, W, orange, { matte: { mode: 'alpha', source: rect('m', 0, W, half) } }));
    const [r, g, b, a] = px(frame, 8);
    expect(a).toBe(128);
    // The subject's own straight colour, scaled only by the matte's 0.5.
    expect([r, g, b]).toEqual([encA(0.9, 0.5), encA(0.3, 0.5), encA(0.1, 0.5)]);
  });

  it('applies after the layer’s effects (a fill does not recolour the matte’s cut-out)', () => {
    const frame = frameOf(
      rect('subject', 0, W, WHITE, {
        effects: [fx('fill', {}, { color: { r: 0, g: 0, b: 1, a: 1 } })],
        matte: { mode: 'alpha', source: rect('m', 0, 32, WHITE) },
      }),
    );
    expect(px(frame, 8)).toEqual([0, 0, 255, 255]);
    expect(px(frame, 48)[3]).toBe(0);
  });
});

describe('R5.4 effects in the reference renderer (spec §5.6)', () => {
  it('fill replaces the colour by the colour’s alpha and keeps the layer’s alpha', () => {
    const half = { r: 0, g: 0, b: 1, a: 0.5 };
    const translucent: Rgba = { r: 1, g: 0, b: 0, a: 0.5 };
    const frame = frameOf(rect('s', 0, W, translucent, { effects: [fx('fill', {}, { color: half })] }));
    const [r, g, b, a] = px(frame, 8);
    expect(a).toBe(128);
    expect([r, g, b]).toEqual([encA(0.5, 0.5), 0, encA(0.5, 0.5)]);
  });

  it('fill defaults to white when the effect has no colour', () => {
    const frame = frameOf(rect('s', 0, W, { r: 0.2, g: 0.4, b: 0.6, a: 1 }, { effects: [fx('fill', {})] }));
    expect(px(frame, 8)).toEqual([255, 255, 255, 255]);
  });

  it('tint maps black to the first colour and white to the second', () => {
    const lo = { r: 0, g: 0, b: 1, a: 1 };
    const hi = { r: 1, g: 1, b: 0, a: 1 };
    const tint = fx('tint', {}, { color: lo, secondaryColor: hi });
    const black = frameOf(rect('s', 0, W, { r: 0, g: 0, b: 0, a: 1 }, { effects: [tint] }));
    const white = frameOf(rect('s', 0, W, WHITE, { effects: [tint] }));
    expect(px(black, 8)).toEqual([0, 0, 255, 255]);
    expect(px(white, 8)).toEqual([255, 255, 0, 255]);
    // Mid grey (linear luminance 0.5) lands halfway.
    const grey = frameOf(rect('s', 0, W, { r: 0.5, g: 0.5, b: 0.5, a: 1 }, { effects: [tint] }));
    expect(px(grey, 8)).toEqual([enc(0.5), enc(0.5), enc(0.5), 255]);
  });

  it('a linear gradient ramp runs from the start colour to the end colour across composition pixels', () => {
    const ramp = fx('gradient-ramp', { startX: 0, startY: 0, endX: W, endY: 0, shape: 0 });
    const frame = frameOf(rect('s', 0, W, { r: 1, g: 0, b: 0, a: 1 }, { effects: [ramp] }));
    // Defaults: black → white. Pixel centre x + 0.5 over 64.
    for (const x of [0, 16, 31, 63]) {
      const t = (x + 0.5) / W;
      expect(px(frame, x)).toEqual([enc(t), enc(t), enc(t), 255]);
    }
  });

  it('a radial ramp is the start colour at its centre and the end colour past its radius', () => {
    const ramp = fx('gradient-ramp', { startX: 32, startY: 16, endX: 48, endY: 16, shape: 1 }, {
      color: { r: 1, g: 0, b: 0, a: 1 },
      secondaryColor: { r: 0, g: 0, b: 1, a: 1 },
    });
    const frame = frameOf(rect('s', 0, W, WHITE, { effects: [ramp] }));
    const centre = px(frame, 32);
    // The pixel centre (32.5, 16.5) is √0.5 px from the ramp's start, over a 16 px radius.
    const t = Math.SQRT1_2 / 16;
    expect(centre).toEqual([enc(1 - t), 0, enc(t), 255]);
    expect(px(frame, 60)).toEqual([0, 0, 255, 255]);
    expect(px(frame, 4)).toEqual([0, 0, 255, 255]);
  });

  it('a ramp fills only the layer’s silhouette, and a zero-length ramp is the start colour', () => {
    const zero = fx('gradient-ramp', { startX: 10, startY: 10, endX: 10, endY: 10, shape: 0 }, { color: { r: 0, g: 1, b: 0, a: 1 } });
    const frame = frameOf(rect('s', 0, 32, WHITE, { effects: [zero] }));
    expect(px(frame, 8)).toEqual([0, 255, 0, 255]);
    expect(px(frame, 48)).toEqual([0, 0, 0, 0]);
  });

  it('a ramp keeps a translucent layer’s alpha (ramp alpha × layer alpha)', () => {
    const ramp = fx('gradient-ramp', { startX: 0, startY: 0, endX: W, endY: 0, shape: 0 }, { color: WHITE, secondaryColor: WHITE });
    const frame = frameOf(rect('s', 0, W, { r: 1, g: 0, b: 0, a: 0.5 }, { effects: [ramp] }));
    // White encoded then premultiplied by 0.5: 255 · 0.4999… (the sRGB curve gives 1 − ε at 1) → 127.
    expect(px(frame, 8)).toEqual([127, 127, 127, 128]);
  });

  it('glow leaves a layer darker than the threshold unchanged', () => {
    const dark: Rgba = { r: 0.1, g: 0.1, b: 0.1, a: 1 };
    const plain = frameOf(rect('s', 16, 32, dark));
    const glowing = frameOf(rect('s', 16, 32, dark, { effects: [fx('glow', { radius: 8, threshold: 0.5, intensity: 2 })] }));
    expect(Buffer.from(renderComposition(glowing).data).equals(Buffer.from(renderComposition(plain).data))).toBe(true);
  });

  it('glow spreads a bright layer past its edge and brightens it, more with more intensity', () => {
    const grey: Rgba = { r: 0.6, g: 0.6, b: 0.6, a: 1 };
    const at = (intensity: number) => frameOf(rect('s', 16, 32, grey, { effects: [fx('glow', { radius: 8, threshold: 0.2, intensity })] }));
    // Just outside the right edge (x 48..): transparent without glow, lit with it.
    expect(px(frameOf(rect('s', 16, 32, grey)), 50)[3]).toBe(0);
    const weak = px(at(0.5), 50);
    const strong = px(at(2), 50);
    expect(weak[3]).toBeGreaterThan(0);
    expect(strong[3]).toBeGreaterThan(weak[3]);
    // Inside, the glow adds to the source: brighter than the plain grey.
    expect(px(at(1), 32)[0]).toBeGreaterThan(px(frameOf(rect('s', 16, 32, grey)), 32)[0]);
  });

  it('every new effect honours its mix (effect opacity) as mix(input, effected, opacity)', () => {
    const base: Rgba = { r: 0.2, g: 0.2, b: 0.2, a: 1 };
    const full = px(frameOf(rect('s', 0, W, base, { effects: [fx('fill', {}, { color: { r: 1, g: 1, b: 1, a: 1 } })] })), 8);
    const half = px(frameOf(rect('s', 0, W, base, { effects: [fx('fill', {}, { color: { r: 1, g: 1, b: 1, a: 1 }, opacity: 0.5 })] })), 8);
    expect(full[0]).toBe(255);
    expect(half[0]).toBe(enc(0.6));
  });
});

describe('R5.3 / R5.4 plan passes', () => {
  const passesOf = (frame: EvaluatedFrame): readonly RenderPass[] => {
    const r = compileFrame(frame);
    if (!r.ok) throw new Error(`compile failed: ${JSON.stringify(r.diagnostics)}`);
    expect(r.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    return r.plan.passes;
  };

  it('a matted layer compiles to one matte pass reading three distinct targets, with the mode', () => {
    for (const mode of ['alpha', 'alpha-inverted', 'luma', 'luma-inverted'] as const) {
      const passes = passesOf(frameOf(rect('subject', 0, W, WHITE, { matte: { mode, source: rect('m', 0, 32, WHITE) } })));
      const mattes = passes.filter((p) => p.kind === 'matte');
      expect(mattes).toHaveLength(1);
      const m = mattes[0]!;
      if (m.kind !== 'matte') throw new Error('unreachable');
      expect(m.mode).toBe(mode);
      expect(new Set([m.source, m.matte, m.target]).size).toBe(3);
      // The matte target is written before the matte pass reads it.
      const index = passes.indexOf(m);
      const writer = passes.findIndex((p) => (p.kind === 'raster' || p.kind === 'effect' || p.kind === 'mask' || p.kind === 'copy' ? p.target : p.kind === 'composite' ? p.destination : null) === m.matte);
      expect(writer).toBeGreaterThanOrEqual(0);
      expect(writer).toBeLessThan(index);
    }
  });

  it('a matted group compiles a matte pass after its children are composited', () => {
    const group: SceneNode = {
      kind: 'group',
      id: 'g',
      transform: mat3FromTRS(0, 0, 1, 1, 0),
      opacity: 1,
      blend: 'normal',
      masks: [],
      effects: [],
      children: [rect('child', 0, W, WHITE)],
      matte: { mode: 'luma', source: rect('m', 0, 32, WHITE) },
    };
    const passes = passesOf(frameOf(group));
    const mattes = passes.filter((p) => p.kind === 'matte');
    expect(mattes).toHaveLength(1);
    expect(mattes[0]).toMatchObject({ mode: 'luma' });
    // And the reference agrees on the picture: the left half only.
    expect(px(frameOf(group), 8)[3]).toBe(255);
    expect(px(frameOf(group), 48)[3]).toBe(0);
  });

  it('an unmatted layer has no matte pass', () => {
    expect(passesOf(frameOf(rect('s', 0, W, WHITE))).some((p) => p.kind === 'matte')).toBe(false);
  });

  it('glow is a bright pass and two blur passes, the vertical one combining with the untouched input', () => {
    const passes = passesOf(frameOf(rect('s', 16, 32, WHITE, { effects: [fx('glow', { radius: 6, threshold: 0.5, intensity: 1 })] })));
    const glow = passes.filter((p) => p.kind === 'effect' && p.effect.type === 'glow');
    expect(glow).toHaveLength(3);
    const [bright, h, v] = glow;
    if (bright?.kind !== 'effect' || h?.kind !== 'effect' || v?.kind !== 'effect') throw new Error('unreachable');
    expect(bright.axis).toBeUndefined();
    expect(h.axis).toBe('horizontal');
    expect(v.axis).toBe('vertical');
    expect(h.source).toBe(bright.target);
    expect(v.source).toBe(h.target);
    // The combine reads the effect's input, which neither blur pass overwrote.
    expect(v.mixSource).toBe(bright.source);
    expect([bright.target, h.target, v.target]).not.toContain(bright.source);
  });

  it('gradient ramp, fill and tint are one effect pass each, carrying both colours', () => {
    const lo = { r: 0, g: 0, b: 1, a: 1 };
    const hi = { r: 1, g: 1, b: 0, a: 1 };
    for (const type of ['gradient-ramp', 'fill', 'tint'] as const) {
      const passes = passesOf(frameOf(rect('s', 0, W, WHITE, { effects: [fx(type, type === 'gradient-ramp' ? { startX: 0, startY: 0, endX: W, endY: 0, shape: 0 } : {}, { color: lo, secondaryColor: hi })] })));
      const effects = passes.filter((p) => p.kind === 'effect');
      expect(effects, type).toHaveLength(1);
      const e = effects[0]!;
      if (e.kind !== 'effect') throw new Error('unreachable');
      expect(e.effect.type).toBe(type);
      expect(e.effect.color).toEqual(lo);
      expect(e.effect.secondaryColor).toEqual(hi);
    }
  });
});
